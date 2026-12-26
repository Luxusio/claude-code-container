import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { gitFixturePath, isolateGitFixture, overwriteGitFixtureFile } from "./helpers/git-fixture.js";
import { directorySymlink } from "./helpers/file-symlink-fixture.js";
import {
    mkdirSync,
    mkdtempSync,
    cpSync,
    readdirSync,
    writeFileSync,
    rmSync,
    existsSync,
    symlinkSync,
    readFileSync,
    lstatSync,
    renameSync,
    statSync,
    realpathSync,
    linkSync,
    chmodSync,
    readlinkSync,
} from "fs";
import { join, dirname, basename, posix, relative, resolve, delimiter } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { spawnSync } from "child_process";
import childProcess from "child_process";
import filesystem from "fs";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "url";
import { NATIVE_RUNTIME_SELECTOR_KEYS } from "../runtime/ports/container-runtime-invocation.js";
import {
    parseWorktreeArg,
    getWorkspacePath,
    validateBranchName,
    WORKTREE_SEPARATOR,
    scanDirectory,
    workspaceExists,
    listWorkspaces,
    branchExistsInRepo,
    createWorkspace,
    removeWorkspace,
    unreachableRecordedGitPath,
    DamagedWorkspaceMetadataError,
    MissingWorkspaceRootRegistrationError,
    repairWorkspaceWorktree,
    pathContent,
    unmanagedPathRefusal,
    relayNestedRemovalError,
    strandedBranchRegistrations,
    pasteableArgument,
    gitFailureReason,
    repairWorkspace,
    isValidWorktree,
    detectBrokenWorktrees,
    fixBrokenWorktree,
    enclosingGitWorkingTree,
    setAsideConflictingContent,
    WorktreeContentConflictError,
    getWorktreeGitMounts,
    containerGitSourceMountPath,
    portableWorktreeGitDirectory,
    portableWorktreeBackpointer,
    assertWorkspaceBranch,
    assertWorkspaceReady,
    assertWorkspaceRootOwnership,
    canRecreateMissingWorkspaceRootRegistration,
    repairWorkspaceRootOwnership,
    detectWorktreeWorkspaceBranch,
    isWorktreeWorkspace,
    needsSubmoduleSetup,
    initWithSubmodules,
} from "../worktree.js";
import { gitArguments } from "./helpers/git-arguments.js";
import { workspaceRemovalFailureNote, assertRemovableWorkspace, strandedBranchNotice } from "../index.js";
import { startsManyProcesses } from "./helpers/limits.js";

startsManyProcesses();

// Fixture homes are private even when production drops inherited Git configuration selectors.
let gitFixtureHome: string;
let restoreGitFixtureEnvironment: () => void;
beforeAll(() => {
    gitFixtureHome = mkdtempSync(join(tmpdir(), "ccc-git-home-"));
    restoreGitFixtureEnvironment = isolateGitFixture(gitFixtureHome);
});
afterAll(() => {
    restoreGitFixtureEnvironment();
    rmSync(gitFixtureHome, { recursive: true, force: true });
});

/** Runs `.git/after-checkout` of a repository after each forced checkout, as another program that works there at that moment. */
const startProgram = childProcess.spawnSync;
beforeAll(() => {
    childProcess.spawnSync = ((command: string, args: string[], options: { cwd?: string }) => {
        const result = startProgram(command, args, options);
        if (command !== "git" || gitArguments(args).slice(0, 2).join(" ") !== "checkout --force") return result;
        const common = startProgram("git", ["rev-parse", "--git-common-dir"], { cwd: options.cwd, encoding: "utf-8" }).stdout.trim();
        const program = resolve(options.cwd ?? ".", common, "after-checkout");
        if (!existsSync(program)) return result;
        const { status } = startProgram("sh", [program], { cwd: options.cwd, stdio: "pipe" });
        return { ...result, status: result.status || status };
    }) as typeof startProgram;
    syncBuiltinESMExports();
});
afterAll(() => {
    childProcess.spawnSync = startProgram;
    syncBuiltinESMExports();
});

/** Helper: create a real git repo with an initial commit */
function initRepo(repoPath: string): void {
    mkdirSync(repoPath, { recursive: true });
    const git = (...args: string[]): void => {
        const result = spawnSync("git", args, { cwd: repoPath, encoding: "utf-8", stdio: "pipe" });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
    };
    git("init", "--initial-branch=master");
    git("config", "user.email", "t@t.com");
    git("config", "user.name", "T");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(repoPath, "init.txt"), "init");
    git("add", ".");
    git("commit", "-m", "init");
}

function failCheckouts(repoPath: string): void {
    const hook = join(repoPath, ".git", "after-checkout");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
}

function withGitMetadataMutation<T>(
    target: string,
    readyPath: string | null,
    operation: () => T,
): T {
    const realGit = spawnSync(
        "sh",
        ["-c", "command -v git"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    ).stdout.trim();
    const wrapperDirectory = join(tmpdir(), `ccc-git-wrapper-${randomUUID()}`);
    const wrapper = join(wrapperDirectory, "git");
    const marker = join(wrapperDirectory, "mutated");
    mkdirSync(wrapperDirectory);
    writeFileSync(
        wrapper,
        [
            "#!/bin/sh",
            "[ \"$2\" = core.fsmonitor=false ] && shift 4",
            "case \" $* \" in",
            "  *\" worktree list \"*)",
            "    if [ ! -e \"$CCC_TEST_GIT_MUTATION_MARKER\" ]"
            + " && { [ -z \"$CCC_TEST_GIT_MUTATION_READY\" ]"
            + " || [ -e \"$CCC_TEST_GIT_MUTATION_READY/.git\" ]; }; then",
            "      printf 'gitdir: /ccc-test-missing-gitdir\\n'"
            + " > \"$CCC_TEST_GIT_MUTATION_TARGET\"",
            "      : > \"$CCC_TEST_GIT_MUTATION_MARKER\"",
            "    fi",
            "    ;;",
            "esac",
            "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "",
        ].join("\n"),
    );
    chmodSync(wrapper, 0o755);
    const previous = {
        path: process.env.PATH,
        realGit: process.env.CCC_TEST_REAL_GIT,
        target: process.env.CCC_TEST_GIT_MUTATION_TARGET,
        ready: process.env.CCC_TEST_GIT_MUTATION_READY,
        marker: process.env.CCC_TEST_GIT_MUTATION_MARKER,
    };
    process.env.PATH = `${wrapperDirectory}${delimiter}${previous.path ?? ""}`;
    process.env.CCC_TEST_REAL_GIT = realGit;
    process.env.CCC_TEST_GIT_MUTATION_TARGET = target;
    process.env.CCC_TEST_GIT_MUTATION_READY = readyPath ?? "";
    process.env.CCC_TEST_GIT_MUTATION_MARKER = marker;
    try {
        const result = operation();
        expect(existsSync(marker)).toBe(true);
        return result;
    } finally {
        for (const [name, value] of [
            ["PATH", previous.path],
            ["CCC_TEST_REAL_GIT", previous.realGit],
            ["CCC_TEST_GIT_MUTATION_TARGET", previous.target],
            ["CCC_TEST_GIT_MUTATION_READY", previous.ready],
            ["CCC_TEST_GIT_MUTATION_MARKER", previous.marker],
        ] as const) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
        rmSync(wrapperDirectory, { recursive: true, force: true });
    }
}

function withGitIndexSwap<T>(
    targetIndex: string,
    replacementIndex: string,
    operation: () => T,
): T {
    const realGit = spawnSync(
        "sh",
        ["-c", "command -v git"],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    ).stdout.trim();
    const wrapperDirectory = join(tmpdir(), `ccc-git-index-wrapper-${randomUUID()}`);
    const wrapper = join(wrapperDirectory, "git");
    const marker = join(wrapperDirectory, "mutated");
    mkdirSync(wrapperDirectory);
    writeFileSync(
        wrapper,
        [
            "#!/bin/sh",
            "[ \"$2\" = core.fsmonitor=false ] && shift 4",
            "if [ \"$1 $2 $3\" = \"ls-files --stage -z\" ]"
            + " && [ ! -e \"$CCC_TEST_GIT_MUTATION_MARKER\" ]; then",
            "  cp \"$CCC_TEST_GIT_INDEX_TARGET\" \"$CCC_TEST_GIT_INDEX_BACKUP\"",
            "  cp \"$CCC_TEST_GIT_INDEX_REPLACEMENT\" \"$CCC_TEST_GIT_INDEX_TARGET\"",
            "  : > \"$CCC_TEST_GIT_MUTATION_MARKER\"",
            "  \"$CCC_TEST_REAL_GIT\" \"$@\" > \"$CCC_TEST_GIT_STDOUT\" 2> \"$CCC_TEST_GIT_STDERR\"",
            "  status=$?",
            "  mv \"$CCC_TEST_GIT_INDEX_BACKUP\" \"$CCC_TEST_GIT_INDEX_TARGET\"",
            "  cat \"$CCC_TEST_GIT_STDOUT\"",
            "  cat \"$CCC_TEST_GIT_STDERR\" >&2",
            "  exit $status",
            "fi",
            "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "",
        ].join("\n"),
    );
    chmodSync(wrapper, 0o755);
    const environment = {
        PATH: process.env.PATH,
        CCC_TEST_REAL_GIT: process.env.CCC_TEST_REAL_GIT,
        CCC_TEST_GIT_INDEX_TARGET: process.env.CCC_TEST_GIT_INDEX_TARGET,
        CCC_TEST_GIT_INDEX_REPLACEMENT: process.env.CCC_TEST_GIT_INDEX_REPLACEMENT,
        CCC_TEST_GIT_INDEX_BACKUP: process.env.CCC_TEST_GIT_INDEX_BACKUP,
        CCC_TEST_GIT_STDOUT: process.env.CCC_TEST_GIT_STDOUT,
        CCC_TEST_GIT_STDERR: process.env.CCC_TEST_GIT_STDERR,
        CCC_TEST_GIT_MUTATION_MARKER: process.env.CCC_TEST_GIT_MUTATION_MARKER,
    };
    process.env.PATH = `${wrapperDirectory}${delimiter}${environment.PATH ?? ""}`;
    process.env.CCC_TEST_REAL_GIT = realGit;
    process.env.CCC_TEST_GIT_INDEX_TARGET = targetIndex;
    process.env.CCC_TEST_GIT_INDEX_REPLACEMENT = replacementIndex;
    process.env.CCC_TEST_GIT_INDEX_BACKUP = join(wrapperDirectory, "index.backup");
    process.env.CCC_TEST_GIT_STDOUT = join(wrapperDirectory, "stdout");
    process.env.CCC_TEST_GIT_STDERR = join(wrapperDirectory, "stderr");
    process.env.CCC_TEST_GIT_MUTATION_MARKER = marker;
    try {
        try {
            const result = operation();
            expect(existsSync(marker)).toBe(true);
            return result;
        } catch (error) {
            expect(existsSync(marker)).toBe(true);
            throw error;
        }
    } finally {
        for (const [name, value] of Object.entries(environment)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(wrapperDirectory, { recursive: true, force: true });
    }
}

// === Pure Function Tests (no I/O) ===

describe("validateBranchName", () => {
    it("accepts valid branch names", () => {
        expect(validateBranchName("feature")).toBe("feature");
        expect(validateBranchName("feature/login")).toBe("feature/login");
        expect(validateBranchName("my-branch")).toBe("my-branch");
        expect(validateBranchName("v1.0")).toBe("v1.0");
        expect(validateBranchName("user/feature/v2")).toBe("user/feature/v2");
    });

    it("rejects empty or blank branch names", () => {
        expect(() => validateBranchName("")).toThrow(/cannot be empty/);
        expect(() => validateBranchName("  ")).toThrow(/cannot be empty/);
    });

    it("rejects branch names starting with dash (flag injection)", () => {
        expect(() => validateBranchName("-b")).toThrow(/cannot start with '-'/);
        expect(() => validateBranchName("--version")).toThrow(
            /cannot start with '-'/,
        );
        expect(() => validateBranchName("-c")).toThrow(/cannot start with '-'/);
    });

    it("rejects branch names with path traversal (..)", () => {
        expect(() => validateBranchName("..")).toThrow(/cannot contain '..'/);
        expect(() => validateBranchName("../etc")).toThrow(
            /cannot contain '..'/,
        );
        expect(() => validateBranchName("foo/../bar")).toThrow(
            /cannot contain '..'/,
        );
    });

    it("rejects forbidden characters", () => {
        expect(() => validateBranchName("feat ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat~ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat^ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat:ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat?ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat*ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat[ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat\\ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat\x00ure")).toThrow(
            /forbidden characters/,
        );
        expect(() => validateBranchName("feat\nure")).toThrow(
            /forbidden characters/,
        );
    });

    it("rejects @{ (git refspec syntax)", () => {
        expect(() => validateBranchName("branch@{upstream}")).toThrow(
            /cannot contain '@\{'/,
        );
    });

    it("allows bare @ in branch name", () => {
        expect(validateBranchName("user@feature")).toBe("user@feature");
    });

    it("rejects branches starting/ending with slash", () => {
        expect(() => validateBranchName("/feature")).toThrow(
            /cannot start or end with '\/'/,
        );
        expect(() => validateBranchName("feature/")).toThrow(
            /cannot start or end with '\/'/,
        );
    });

    it("rejects consecutive slashes", () => {
        expect(() => validateBranchName("feat//ure")).toThrow(
            /cannot contain consecutive slashes/,
        );
    });

    it("rejects branch ending with .lock", () => {
        expect(() => validateBranchName("feature.lock")).toThrow(
            /cannot end with '.lock'/,
        );
    });

    it("rejects branch ending with dot", () => {
        expect(() => validateBranchName("feature.")).toThrow(
            /cannot end with '.'/,
        );
    });

    it("rejects excessively long branch names", () => {
        const longBranch = "a".repeat(300);
        expect(() => validateBranchName(longBranch)).toThrow(/too long/);
    });

    it("accepts branch at max length", () => {
        const branch = "a".repeat(255);
        expect(validateBranchName(branch)).toBe(branch);
    });
});

describe("recreating a workspace with stale nested registration", () => {
    let source: string;

    beforeEach(() => {
        source = join(tmpdir(), `ccc-nested-stale-${randomUUID()}`);
        initRepo(source);
    });

    afterEach(() => {
        rmSync(getWorkspacePath(source, "stale-rebuild"), { recursive: true, force: true });
        rmSync(source, { recursive: true, force: true });
    });

    function createStaleNestedRegistration(names: string[]): {
        workspace: string;
        staleManagement: string;
    } {
        for (const name of names) initRepo(join(source, name));
        const workspace = createWorkspace(source, "stale-rebuild").workspacePath;
        const nested = join(workspace, names[0]);
        expect(isValidWorktree(nested, join(source, names[0]))).toBe(true);
        const gitLink = readFileSync(join(nested, ".git"), "utf-8").trim();
        const staleManagement = resolve(nested, gitLink.slice("gitdir: ".length));
        rmSync(workspace, { recursive: true, force: true });
        const pruned = spawnSync("git", ["worktree", "prune", "--expire", "now"], {
            cwd: source,
            encoding: "utf-8",
        });
        expect(pruned.status).toBe(0);
        expect(existsSync(staleManagement)).toBe(true);
        return { workspace, staleManagement };
    }

    it("recreates the exact missing nested worktree and preserves its old registration", () => {
        const { workspace, staleManagement } = createStaleNestedRegistration(["a-stale"]);
        const oldHead = readFileSync(join(staleManagement, "HEAD"), "utf-8");
        const oldIndex = readFileSync(join(staleManagement, "index"));

        createWorkspace(source, "stale-rebuild");

        expect(isValidWorktree(join(workspace, "a-stale"), join(source, "a-stale"))).toBe(true);
        const backups = readdirSync(join(source, "a-stale", ".git"))
            .filter((name) => name.startsWith(".ccc-worktree-quarantine-"));
        expect(backups).toHaveLength(1);
        const backup = join(source, "a-stale", ".git", backups[0], basename(staleManagement));
        expect(readFileSync(join(backup, "HEAD"), "utf-8")).toBe(oldHead);
        expect(readFileSync(join(backup, "index"))).toEqual(oldIndex);
    });

    it("refuses a locked missing registration and leaves it in place", () => {
        const nested = join(source, "a-stale");
        initRepo(nested);
        const workspace = createWorkspace(source, "stale-rebuild").workspacePath;
        const nestedWorkspace = join(workspace, "a-stale");
        const locked = spawnSync("git", ["worktree", "lock", nestedWorkspace, "--reason", "offline"], {
            cwd: nested,
            encoding: "utf-8",
        });
        expect(locked.status).toBe(0);
        rmSync(workspace, { recursive: true, force: true });
        spawnSync("git", ["worktree", "prune", "--expire", "now"], {
            cwd: source,
            stdio: "pipe",
        });
        expect(() => createWorkspace(source, "stale-rebuild")).toThrow("is locked");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nested,
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(nestedWorkspace)}`);
        expect(listed.stdout).toContain("locked offline");
        expect(existsSync(workspace)).toBe(false);
    });

    it("refuses a missing registration for another branch", () => {
        const nested = join(source, "a-stale");
        initRepo(nested);
        const workspace = createWorkspace(source, "stale-rebuild").workspacePath;
        const nestedWorkspace = join(workspace, "a-stale");
        const renamed = spawnSync("git", ["branch", "-m", "foreign-stale"], {
            cwd: nestedWorkspace,
            encoding: "utf-8",
        });
        expect(renamed.status).toBe(0);
        const link = readFileSync(join(nestedWorkspace, ".git"), "utf-8").trim();
        const management = resolve(nestedWorkspace, link.slice("gitdir: ".length));
        rmSync(workspace, { recursive: true, force: true });
        spawnSync("git", ["worktree", "prune", "--expire", "now"], {
            cwd: source,
            stdio: "pipe",
        });

        expect(() => createWorkspace(source, "stale-rebuild"))
            .toThrow("belongs to another branch");
        expect(existsSync(management)).toBe(true);
        expect(existsSync(workspace)).toBe(false);
    });

    it("restores the stale registration when a later nested worktree fails", () => {
        const { workspace, staleManagement } = createStaleNestedRegistration([
            "a-stale", "z-fail",
        ]);
        const oldHead = readFileSync(join(staleManagement, "HEAD"), "utf-8");
        const checkedOut = spawnSync("git", ["checkout", "--ignore-other-worktrees", "stale-rebuild"], {
            cwd: join(source, "z-fail"),
            encoding: "utf-8",
        });
        expect(checkedOut.status).toBe(0);

        expect(() => createWorkspace(source, "stale-rebuild"))
            .toThrow("Failed to create nested worktree for z-fail");

        expect(readFileSync(join(staleManagement, "HEAD"), "utf-8")).toBe(oldHead);
        expect(existsSync(workspace)).toBe(false);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: join(source, "a-stale"),
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(join(workspace, "a-stale"))}`);
        expect(readdirSync(join(source, "a-stale", ".git"))
            .filter((name) => name.startsWith(".ccc-worktree-quarantine-"))).toEqual([]);
        const failedRepoList = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: join(source, "z-fail"),
            encoding: "utf-8",
        });
        expect(failedRepoList.stdout).toContain(`worktree ${gitFixturePath(join(workspace, "z-fail"))}`);
        expect(readdirSync(join(source, "z-fail", ".git"))
            .filter((name) => name.startsWith(".ccc-worktree-quarantine-"))).toEqual([]);
    });
});

describe("parseWorktreeArg", () => {
    it('returns branch for "@feature"', () => {
        expect(parseWorktreeArg("@feature")).toEqual({ branch: "feature" });
    });

    it('returns branch for "@feature/login"', () => {
        expect(parseWorktreeArg("@feature/login")).toEqual({
            branch: "feature/login",
        });
    });

    it('returns null branch for bare "@" (list mode)', () => {
        expect(parseWorktreeArg("@")).toEqual({ branch: null });
    });

    it("returns null for empty string", () => {
        expect(parseWorktreeArg("")).toBeNull();
    });

    it("returns null for non-@ string", () => {
        expect(parseWorktreeArg("feature")).toBeNull();
    });

    it("returns null for regular commands", () => {
        expect(parseWorktreeArg("shell")).toBeNull();
        expect(parseWorktreeArg("stop")).toBeNull();
        expect(parseWorktreeArg("--continue")).toBeNull();
    });

    it('handles "@my-branch-name"', () => {
        expect(parseWorktreeArg("@my-branch-name")).toEqual({
            branch: "my-branch-name",
        });
    });
});

describe("getWorkspacePath", () => {
    const source = resolve("projects");

    it("creates sibling path with separator", () => {
        const result = getWorkspacePath(source, "feature");
        expect(result).toBe(join(dirname(source), `projects${WORKTREE_SEPARATOR}feature`));
    });

    it("replaces / in branch name with -", () => {
        const result = getWorkspacePath(source, "feature/login");
        expect(result).toBe(join(dirname(source), `projects${WORKTREE_SEPARATOR}feature-login`));
    });

    it("handles nested slashes", () => {
        const result = getWorkspacePath(source, "user/feature/v2");
        expect(result).toBe(join(dirname(source), `projects${WORKTREE_SEPARATOR}user-feature-v2`));
    });

    it("returns consistent results", () => {
        const r1 = getWorkspacePath(source, "feature");
        const r2 = getWorkspacePath(source, "feature");
        expect(r1).toBe(r2);
    });

    it("creates path in parent directory", () => {
        const parent = resolve("home", "user");
        const result = getWorkspacePath(join(parent, "my-project"), "dev");
        expect(result).toBe(join(parent, `my-project${WORKTREE_SEPARATOR}dev`));
    });
});

describe("WORKTREE_SEPARATOR", () => {
    it('is "--"', () => {
        expect(WORKTREE_SEPARATOR).toBe("--");
    });
});

// === Filesystem Tests (uses tmp dir) ===

describe("scanDirectory", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("returns empty for non-existent directory", () => {
        expect(scanDirectory("/nonexistent-path-12345")).toEqual([]);
    });

    it("returns empty for empty directory", () => {
        expect(scanDirectory(tmpDir)).toEqual([]);
    });

    it("identifies git repos", () => {
        const repoDir = join(tmpDir, "my-repo");
        mkdirSync(join(repoDir, ".git"), { recursive: true });

        const entries = scanDirectory(tmpDir);
        expect(entries).toHaveLength(1);
        expect(entries[0].name).toBe("my-repo");
        expect(entries[0].isGitRepo).toBe(true);
    });

    it("identifies git repos with .git file (gitlink/worktree)", () => {
        const repoDir = join(tmpDir, "worktree-repo");
        mkdirSync(repoDir);
        writeFileSync(
            join(repoDir, ".git"),
            "gitdir: /some/other/repo/.git/worktrees/worktree-repo",
        );

        const entries = scanDirectory(tmpDir);
        expect(entries).toHaveLength(1);
        expect(entries[0].name).toBe("worktree-repo");
        expect(entries[0].isGitRepo).toBe(true);
    });

    it("identifies non-repo directories", () => {
        mkdirSync(join(tmpDir, "shared"));

        const entries = scanDirectory(tmpDir);
        expect(entries).toHaveLength(1);
        expect(entries[0].name).toBe("shared");
        expect(entries[0].isGitRepo).toBe(false);
    });

    it("includes files as non-repo entries", () => {
        writeFileSync(join(tmpDir, "docker-compose.yml"), "version: 3");

        const entries = scanDirectory(tmpDir);
        expect(entries).toHaveLength(1);
        expect(entries[0].name).toBe("docker-compose.yml");
        expect(entries[0].isGitRepo).toBe(false);
    });

    it("includes symlinks as non-repo entries", () => {
        mkdirSync(join(tmpDir, "real-dir"));
        directorySymlink(join(tmpDir, "real-dir"), join(tmpDir, "link-dir"));

        const entries = scanDirectory(tmpDir);
        const names = entries.map((e) => e.name).sort();
        expect(names).toEqual(["link-dir", "real-dir"]);

        const link = entries.find((e) => e.name === "link-dir");
        expect(link!.isGitRepo).toBe(false);
    });

    it("skips .git but includes other dotfiles", () => {
        mkdirSync(join(tmpDir, ".git"));
        mkdirSync(join(tmpDir, ".claude"));
        writeFileSync(join(tmpDir, ".env"), "SECRET=1");
        mkdirSync(join(tmpDir, "visible"));

        const entries = scanDirectory(tmpDir);
        const names = entries.map((e) => e.name).sort();
        expect(names).toEqual([".claude", ".env", "visible"]);
    });

    it("handles mixed content", () => {
        mkdirSync(join(tmpDir, "frontend", ".git"), { recursive: true });
        mkdirSync(join(tmpDir, "backend", ".git"), { recursive: true });
        mkdirSync(join(tmpDir, "shared"));
        writeFileSync(join(tmpDir, "README.md"), "# Test");
        mkdirSync(join(tmpDir, ".git"), { recursive: true }); // .git skipped

        const entries = scanDirectory(tmpDir);
        const names = entries.map((e) => e.name).sort();
        expect(names).toEqual(["README.md", "backend", "frontend", "shared"]);

        const repos = entries.filter((e) => e.isGitRepo);
        expect(repos).toHaveLength(2);
    });
});

describe("workspaceExists", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("returns false when workspace does not exist", () => {
        expect(workspaceExists(tmpDir, "feature")).toBe(false);
    });

    it("returns true when workspace exists", () => {
        const wsPath = getWorkspacePath(tmpDir, "feature");
        mkdirSync(wsPath, { recursive: true });
        expect(workspaceExists(tmpDir, "feature")).toBe(true);
    });
});

describe("listWorkspaces", () => {
    let parentDir: string;
    let sourceDir: string;

    beforeEach(() => {
        parentDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        sourceDir = join(parentDir, "projects");
        mkdirSync(sourceDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(parentDir, { recursive: true, force: true });
    });

    it("returns empty when no workspaces", () => {
        expect(listWorkspaces(sourceDir)).toEqual([]);
    });

    it("finds workspaces with separator pattern", () => {
        mkdirSync(join(parentDir, `projects${WORKTREE_SEPARATOR}feature`));
        mkdirSync(join(parentDir, `projects${WORKTREE_SEPARATOR}hotfix`));

        const workspaces = listWorkspaces(sourceDir);
        expect(workspaces).toHaveLength(2);

        const branches = workspaces.map((w) => w.branch).sort();
        expect(branches).toEqual(["feature", "hotfix"]);
    });

    it("reads original branch name from metadata", () => {
        const wsDir = join(
            parentDir,
            `projects${WORKTREE_SEPARATOR}feature-login`,
        );
        mkdirSync(wsDir);

        const workspaces = listWorkspaces(sourceDir);
        expect(workspaces).toHaveLength(1);
        // Without git, falls back to dirname-derived branch name
        expect(workspaces[0].branch).toBe("feature-login");
    });

    it("falls back to dirname when not a git repo", () => {
        mkdirSync(join(parentDir, `projects${WORKTREE_SEPARATOR}feature`));

        const workspaces = listWorkspaces(sourceDir);
        expect(workspaces[0].branch).toBe("feature");
    });

    it("ignores unrelated sibling directories", () => {
        mkdirSync(join(parentDir, "other-project"));
        mkdirSync(join(parentDir, `projects${WORKTREE_SEPARATOR}feature`));

        const workspaces = listWorkspaces(sourceDir);
        expect(workspaces).toHaveLength(1);
        expect(workspaces[0].branch).toBe("feature");
    });

    it("ignores files matching the pattern", () => {
        writeFileSync(
            join(parentDir, `projects${WORKTREE_SEPARATOR}not-a-dir`),
            "file",
        );
        expect(listWorkspaces(sourceDir)).toEqual([]);
    });

    it("returns empty when parent directory does not exist", () => {
        expect(listWorkspaces("/nonexistent-parent-12345/child")).toEqual([]);
    });
});

// === Git Integration Tests (real git repos in tmp) ===

describe("branchExistsInRepo", () => {
    let tmpDir: string;
    let repoPath: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        repoPath = join(tmpDir, "repo");
        initRepo(repoPath);
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('returns "local" for existing local branch', () => {
        spawnSync("git", ["branch", "feature"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        expect(branchExistsInRepo(repoPath, "feature")).toBe("local");
    });

    it('returns "none" for non-existent branch', () => {
        expect(branchExistsInRepo(repoPath, "nonexistent")).toBe("none");
    });

    it("uses the documented exact-ref missing status for an absent branch", () => {
        const runner = vi.fn(() => ({
            pid: 1,
            output: [null, "", ""],
            stdout: "",
            stderr: "",
            status: 1,
            signal: null,
        })) as unknown as typeof spawnSync;

        expect(branchExistsInRepo(repoPath, "new-on-windows", runner)).toBe("none");
        expect(runner).toHaveBeenNthCalledWith(
            1,
            "git",
            ["show-ref", "--quiet", "--verify", "--", "refs/heads/new-on-windows"],
            expect.objectContaining({ cwd: repoPath }),
        );
        expect(runner).toHaveBeenNthCalledWith(
            2,
            "git",
            ["show-ref", "--quiet", "--verify", "--", "refs/remotes/origin/new-on-windows"],
            expect.objectContaining({ cwd: repoPath }),
        );
    });

    it("fails closed when Git for Windows cannot spawn exact-ref inspection", () => {
        const error = Object.assign(new Error("spawnSync git EINVAL"), { code: "EINVAL" });
        const runner = vi.fn(() => ({
            pid: 0,
            output: [null, null, null],
            stdout: null,
            stderr: null,
            status: null,
            signal: null,
            error,
        })) as unknown as typeof spawnSync;

        expect(() => branchExistsInRepo(repoPath, "new-on-windows", runner))
            .toThrow("Unable to inspect local branch 'new-on-windows' (spawn-EINVAL).");
    });

    it("fails closed when exact-ref inspection fails", () => {
        const runner = vi.fn(() => ({
            pid: 1,
            output: [null, "", "fatal"],
            stdout: "",
            stderr: "fatal",
            status: 128,
            signal: null,
        })) as unknown as typeof spawnSync;

        expect(() => branchExistsInRepo(repoPath, "new-on-windows", runner))
            .toThrow("Unable to inspect local branch 'new-on-windows' (exit-128).");
    });

    it("fails closed when remote exact-ref inspection fails", () => {
        const runner = (vi.fn()
            .mockReturnValueOnce({ pid: 1, output: [null, "", ""], stdout: "", stderr: "", status: 1, signal: null })
            .mockReturnValueOnce({ pid: 1, output: [null, "", "fatal"], stdout: "", stderr: "fatal", status: 128, signal: null })) as unknown as typeof spawnSync;

        expect(() => branchExistsInRepo(repoPath, "new-on-windows", runner))
            .toThrow("Unable to inspect remote branch 'new-on-windows' (exit-128).");
    });

    it("does not treat a missing exact ref as a prefix descendant", () => {
        const runner = (vi.fn()
            .mockReturnValueOnce({ pid: 1, output: [null, "", ""], stdout: "", stderr: "", status: 1, signal: null })
            .mockReturnValueOnce({ pid: 1, output: [null, "", ""], stdout: "", stderr: "", status: 1, signal: null })) as unknown as typeof spawnSync;

        expect(branchExistsInRepo(repoPath, "feature", runner)).toBe("none");
    });

    it('returns "local" for current branch (master/main)', () => {
        const result = spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: repoPath, encoding: "utf-8", stdio: "pipe" },
        );
        const defaultBranch = result.stdout.trim();
        expect(branchExistsInRepo(repoPath, defaultBranch)).toBe("local");
    });

    it('returns "none" for tag names (refs/heads/ restriction)', () => {
        spawnSync("git", ["tag", "v1.0"], { cwd: repoPath, stdio: "pipe" });
        // Tags should NOT match — only branch refs
        expect(branchExistsInRepo(repoPath, "v1.0")).toBe("none");
    });
});

describe("createWorkspace", () => {
    let tmpDir: string;
    let sourceDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        sourceDir = join(tmpDir, "projects");
        mkdirSync(sourceDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("validates branch name before any operations", () => {
        initRepo(join(sourceDir, "repo-a"));
        expect(() => createWorkspace(sourceDir, "--evil")).toThrow(
            /cannot start with '-'/,
        );
        expect(() => createWorkspace(sourceDir, "../etc")).toThrow(
            /cannot contain '..'/,
        );
    });

    it("throws when no git repos found", () => {
        mkdirSync(join(sourceDir, "shared"));
        writeFileSync(join(sourceDir, "file.txt"), "hello");

        expect(() => createWorkspace(sourceDir, "feature")).toThrow(
            /No git repositories found/,
        );
    });

    it("creates worktrees for git repos and copies others", () => {
        initRepo(join(sourceDir, "repo-a"));
        mkdirSync(join(sourceDir, "shared"));
        writeFileSync(join(sourceDir, "shared", "config.json"), '{"a":1}');
        writeFileSync(join(sourceDir, "docker-compose.yml"), "version: 3");

        const result = createWorkspace(sourceDir, "feature");

        // Check workspace was created
        expect(existsSync(result.workspacePath)).toBe(true);

        // Check git worktree
        expect(result.created).toHaveLength(1);
        expect(result.created[0].name).toBe("repo-a");
        expect(result.created[0].branch).toBe("feature");
        expect(result.created[0].action).toBe("worktree-new");

        // Check worktree directory exists
        expect(existsSync(join(result.workspacePath, "repo-a"))).toBe(true);

        // Check copies
        expect(result.copied).toContain("shared");
        expect(result.copied).toContain("docker-compose.yml");

        // Verify copies are independent (not symlinks)
        expect(existsSync(join(result.workspacePath, "shared", "config.json"))).toBe(true);
        const lstat = lstatSync(join(result.workspacePath, "shared"));
        expect(lstat.isSymbolicLink()).toBe(false);
        expect(lstat.isDirectory()).toBe(true);
    });

    it("creates worktree on the correct branch", () => {
        initRepo(join(sourceDir, "repo-a"));

        const result = createWorkspace(sourceDir, "feature/login");

        // Verify branch via git
        const gitResult = spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: join(result.workspacePath, "repo-a"), encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        expect(gitResult.stdout.trim()).toBe("feature/login");
    });

    it("creates worktree from existing local branch", () => {
        initRepo(join(sourceDir, "repo-a"));
        spawnSync("git", ["branch", "existing-branch"], {
            cwd: join(sourceDir, "repo-a"),
            stdio: "pipe",
        });

        const result = createWorkspace(sourceDir, "existing-branch");
        expect(result.created[0].action).toBe("worktree-existing");
    });

    it("handles multiple git repos", () => {
        initRepo(join(sourceDir, "repo-a"));
        initRepo(join(sourceDir, "repo-b"));

        const result = createWorkspace(sourceDir, "multi-test");
        expect(result.created).toHaveLength(2);
        const names = result.created.map((c) => c.name).sort();
        expect(names).toEqual(["repo-a", "repo-b"]);
    });

    it("throws EEXIST when workspace already exists (atomic create)", () => {
        initRepo(join(sourceDir, "repo-a"));

        createWorkspace(sourceDir, "dup-test");

        // Second create should fail with clear message
        expect(() => createWorkspace(sourceDir, "dup-test")).toThrow(
            /already exists/,
        );
    });

    it("rolls back on git worktree failure", () => {
        initRepo(join(sourceDir, "repo-a"));

        // Get current branch name
        const result = spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            {
                cwd: join(sourceDir, "repo-a"),
                encoding: "utf-8",
                stdio: "pipe",
            },
        );
        const currentBranch = result.stdout.trim();

        // Trying to create worktree for currently checked-out branch fails
        expect(() => createWorkspace(sourceDir, currentBranch)).toThrow(
            /Failed to create worktree/,
        );

        // Workspace directory should be cleaned up (rollback)
        const wsPath = getWorkspacePath(sourceDir, currentBranch);
        expect(existsSync(wsPath)).toBe(false);
    });

    it("rolls back partial worktrees on multi-repo failure", () => {
        initRepo(join(sourceDir, "repo-a"));
        initRepo(join(sourceDir, "repo-b"));

        // Create branch only in repo-a, checkout it in repo-b to cause conflict
        spawnSync("git", ["checkout", "-b", "conflict-branch"], {
            cwd: join(sourceDir, "repo-b"),
            stdio: "pipe",
        });

        // repo-a will succeed (new branch), repo-b will fail (branch checked out)
        expect(() =>
            createWorkspace(sourceDir, "conflict-branch"),
        ).toThrow(/Failed to create worktree/);

        // Workspace directory should be cleaned up
        const wsPath = getWorkspacePath(sourceDir, "conflict-branch");
        expect(existsSync(wsPath)).toBe(false);
        expect(branchExistsInRepo(join(sourceDir, "repo-a"), "conflict-branch"))
            .toBe("none");
    });

    it("rolls back a unified workspace when nested worktree creation fails", () => {
        initRepo(sourceDir);
        const nestedRepo = join(sourceDir, "nested");
        initRepo(nestedRepo);
        spawnSync("git", ["switch", "-c", "nested-conflict"], {
            cwd: nestedRepo,
            stdio: "pipe",
        });

        expect(() => createWorkspace(sourceDir, "nested-conflict"))
            .toThrow("Failed to create nested worktree for nested");
        expect(existsSync(getWorkspacePath(sourceDir, "nested-conflict"))).toBe(false);
        expect(branchExistsInRepo(sourceDir, "nested-conflict")).toBe("none");
    });

    it("rolls back a side-effecting failed multi-repo worktree add", () => {
        const repoPath = join(sourceDir, "repo-a");
        initRepo(repoPath);
        failCheckouts(repoPath);

        expect(() => createWorkspace(sourceDir, "hook-failure"))
            .toThrow("Failed to create worktree for repo-a");

        const wsPath = getWorkspacePath(sourceDir, "hook-failure");
        expect(existsSync(wsPath)).toBe(false);
        expect(branchExistsInRepo(repoPath, "hook-failure")).toBe("none");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: repoPath,
            encoding: "utf-8",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(wsPath));
    });

    it.skipIf(process.platform === "win32")("preserves a replacement worktree during later multi-repo rollback", () => {
        const firstRepo = join(sourceDir, "a-first");
        const failingRepo = join(sourceDir, "z-failing");
        const branch = "later-rollback-race";
        const workspace = getWorkspacePath(sourceDir, branch);
        const firstDestination = join(workspace, "a-first");
        const movedFirstDestination = `${firstDestination}.owned`;
        const foreignWorktree = join(tmpDir, "foreign-replacement-worktree");
        initRepo(firstRepo);
        initRepo(failingRepo);
        spawnSync("git", ["worktree", "add", "-b", "foreign-replacement", foreignWorktree], {
            cwd: firstRepo,
            stdio: "pipe",
        });
        const hook = join(failingRepo, ".git", "after-checkout");
        writeFileSync(
            hook,
            [
                "#!/bin/sh",
                `mv "${firstDestination}" "${movedFirstDestination}"`,
                `mv "${foreignWorktree}" "${firstDestination}"`,
                `git -C "${firstRepo}" worktree repair "${firstDestination}"`,
                "exit 1",
                "",
            ].join("\n"),
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(sourceDir, branch))
            .toThrow("registration ownership changed");
        expect(isValidWorktree(firstDestination, firstRepo)).toBe(true);
        expect(detectWorktreeWorkspaceBranch(firstDestination))
            .toBe("foreign-replacement");
        expect(branchExistsInRepo(firstRepo, branch)).toBe("local");

        rmSync(hook);
        spawnSync("git", ["worktree", "remove", "--force", firstDestination], {
            cwd: firstRepo,
            stdio: "pipe",
        });
        spawnSync("git", ["worktree", "repair", movedFirstDestination], {
            cwd: firstRepo,
            stdio: "pipe",
        });
        spawnSync("git", ["worktree", "remove", "--force", movedFirstDestination], {
            cwd: firstRepo,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "-D", branch], {
            cwd: firstRepo,
            stdio: "pipe",
        });
        rmSync(workspace, { recursive: true, force: true });
    });

    it("copies the links of a folder beside the repositories as links, and removes them again", () => {
        initRepo(join(sourceDir, "repo-a"));
        const configDir = join(sourceDir, "config");
        mkdirSync(join(configDir, "tools"), { recursive: true });
        writeFileSync(join(configDir, "tools", "target.txt"), "target");
        symlinkSync(process.platform === "win32" ? join(configDir, "tools") : "tools", join(configDir, "linked"), "junction");
        if (process.platform !== "win32") symlinkSync("missing", join(configDir, "dangling"));

        const { workspacePath, copied } = createWorkspace(sourceDir, "with-links");
        expect(copied).toEqual(["config"]);
        expect(lstatSync(join(workspacePath, "config", "linked")).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(workspacePath, "config", "linked", "target.txt"), "utf8")).toBe("target");
        expect(removeWorkspace(sourceDir, "with-links").errors).toEqual([]);
        expect(existsSync(workspacePath)).toBe(false);
        expect(readFileSync(join(configDir, "tools", "target.txt"), "utf8")).toBe("target");
    });

    it("rolls back when an entry cannot be copied, and removes what is left with force", () => {
        initRepo(join(sourceDir, "repo-a"));
        mkdirSync(join(sourceDir, "config", ...Array.from({ length: 22 }, () => "d")), { recursive: true });

        expect(() => createWorkspace(sourceDir, "failed-copy")).toThrow("nesting is too deep");
        const workspace = getWorkspacePath(sourceDir, "failed-copy");
        expect(existsSync(join(workspace, "config"))).toBe(true);
        expect(branchExistsInRepo(join(sourceDir, "repo-a"), "failed-copy")).toBe("none");
        expect(removeWorkspace(sourceDir, "failed-copy", { force: true }).errors).toEqual([]);
        expect(existsSync(workspace)).toBe(false);
    });

    it("works with lists of files that are longer than one megabyte", () => {
        const repo = join(sourceDir, "repo-a");
        initRepo(repo);
        const folder = "a-rather-long-name-of-a-folder-so-that-few-files-make-a-long-list-".repeat(2);
        mkdirSync(join(repo, folder));
        writeFileSync(join(repo, ".gitignore"), "ignored-*\n");
        const blob = spawnSync("git", ["hash-object", "-w", ".gitignore"], { cwd: repo, encoding: "utf8" }).stdout.trim();
        const listed = Array.from({ length: 6000 }, (_, index) => `100644 ${blob}\t${folder}/tracked-${index}\n`).join("");
        expect(listed.length).toBeGreaterThan(1024 * 1024);
        expect(spawnSync("git", ["update-index", "--index-info"], { cwd: repo, input: listed }).status).toBe(0);
        spawnSync("git", ["add", ".gitignore"], { cwd: repo });
        spawnSync("git", ["commit", "-qm", "many files"], { cwd: repo });
        spawnSync("git", ["checkout", "-qf", "HEAD"], { cwd: repo });

        const { workspacePath } = createWorkspace(repo, "many-files");
        expect(existsSync(join(workspacePath, folder, "tracked-5999"))).toBe(true);
        for (let index = 0; index < 6000; index++) writeFileSync(join(workspacePath, folder, `ignored-${index}`), "");
        expect(removeWorkspace(repo, "many-files").errors.join()).toContain("ignored files");
        expect(removeWorkspace(repo, "many-files", { force: true }).errors.join()).toBe("");
        expect(existsSync(workspacePath)).toBe(false);
    }, 180_000);

    it("creates worktree from remote branch", () => {
        // Create a "remote" bare repo and a local clone
        const bareRepo = join(tmpDir, "bare-origin.git");
        spawnSync("git", ["init", "--bare", bareRepo], { stdio: "pipe" });

        const originClone = join(tmpDir, "origin-clone");
        spawnSync("git", ["clone", bareRepo, originClone], { stdio: "pipe" });
        spawnSync("git", ["config", "user.email", "t@t.com"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["config", "user.name", "T"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["config", "commit.gpgsign", "false"], {
            cwd: originClone,
            stdio: "pipe",
        });
        writeFileSync(join(originClone, "file.txt"), "content");
        spawnSync("git", ["add", "."], { cwd: originClone, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "init"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["checkout", "-b", "remote-only"], {
            cwd: originClone,
            stdio: "pipe",
        });
        writeFileSync(join(originClone, "remote.txt"), "remote content");
        spawnSync("git", ["add", "."], { cwd: originClone, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "remote commit"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["push", "origin", "remote-only"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["checkout", "-"], {
            cwd: originClone,
            stdio: "pipe",
        });
        spawnSync("git", ["push", "origin", "HEAD"], {
            cwd: originClone,
            stdio: "pipe",
        });

        // Clone into source dir
        const repoInSource = join(sourceDir, "repo-remote");
        spawnSync("git", ["clone", bareRepo, repoInSource], {
            stdio: "pipe",
        });
        spawnSync("git", ["fetch", "origin"], {
            cwd: repoInSource,
            stdio: "pipe",
        });
        spawnSync("git", ["config", "--local", "branch.autoSetupRebase", "remote"], {
            cwd: repoInSource,
            stdio: "pipe",
        });

        const wsResult = createWorkspace(sourceDir, "remote-only");
        expect(wsResult.created[0].action).toBe("worktree-remote");
        expect(wsResult.created[0].branch).toBe("remote-only");
        const upstream = spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "remote-only@{upstream}"],
            { cwd: repoInSource, encoding: "utf-8" },
        );
        expect(upstream.status).toBe(0);
        expect(upstream.stdout.trim()).toBe("origin/remote-only");
        const rebase = spawnSync(
            "git",
            ["config", "--local", "--get", "branch.remote-only.rebase"],
            { cwd: repoInSource, encoding: "utf-8" },
        );
        expect(rebase.stdout.trim()).toBe("true");
    });

    it("restores pre-existing tracking config when remote worktree checkout fails", () => {
        const bareRepo = join(tmpDir, "rollback-origin.git");
        const publisher = join(tmpDir, "rollback-publisher");
        const repoInSource = join(sourceDir, "repo-remote-rollback");
        spawnSync("git", ["init", "--bare", bareRepo], { stdio: "pipe" });
        spawnSync("git", ["clone", bareRepo, publisher], { stdio: "pipe" });
        spawnSync("git", ["config", "user.email", "t@t.com"], {
            cwd: publisher,
            stdio: "pipe",
        });
        spawnSync("git", ["config", "user.name", "T"], {
            cwd: publisher,
            stdio: "pipe",
        });
        writeFileSync(join(publisher, "file.txt"), "content");
        spawnSync("git", ["add", "."], { cwd: publisher, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "init"], { cwd: publisher, stdio: "pipe" });
        spawnSync("git", ["switch", "-c", "remote-rollback"], {
            cwd: publisher,
            stdio: "pipe",
        });
        spawnSync("git", ["push", "origin", "remote-rollback"], {
            cwd: publisher,
            stdio: "pipe",
        });
        spawnSync("git", ["clone", bareRepo, repoInSource], { stdio: "pipe" });
        spawnSync("git", ["fetch", "origin"], { cwd: repoInSource, stdio: "pipe" });
        spawnSync("git", ["config", "--local", "branch.autoSetupRebase", "remote"], {
            cwd: repoInSource,
            stdio: "pipe",
        });
        spawnSync(
            "git",
            ["config", "--local", "--add", "branch.remote-rollback.remote", "pre-existing"],
            { cwd: repoInSource, stdio: "pipe" },
        );
        spawnSync(
            "git",
            ["config", "--local", "--add", "branch.remote-rollback.merge", "refs/heads/old"],
            { cwd: repoInSource, stdio: "pipe" },
        );
        const hook = join(repoInSource, ".git", "after-checkout");
        writeFileSync(
            hook,
            [
                "#!/bin/sh",
                "git update-ref -d refs/heads/remote-rollback",
                "exit 1",
                "",
            ].join("\n"),
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(sourceDir, "remote-rollback"))
            .toThrow("Failed to create worktree");
        expect(branchExistsInRepo(repoInSource, "remote-rollback")).toBe("remote");
        const workspace = getWorkspacePath(sourceDir, "remote-rollback");
        expect(existsSync(workspace)).toBe(false);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: repoInSource,
            encoding: "utf-8",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(workspace));
        const remote = spawnSync(
            "git",
            ["config", "--local", "--get-all", "branch.remote-rollback.remote"],
            { cwd: repoInSource, encoding: "utf-8" },
        );
        const merge = spawnSync(
            "git",
            ["config", "--local", "--get-all", "branch.remote-rollback.merge"],
            { cwd: repoInSource, encoding: "utf-8" },
        );
        const rebase = spawnSync(
            "git",
            ["config", "--local", "--get-all", "branch.remote-rollback.rebase"],
            { cwd: repoInSource, encoding: "utf-8" },
        );
        expect(remote.stdout.trim()).toBe("pre-existing");
        expect(merge.stdout.trim()).toBe("refs/heads/old");
        expect(rebase.status).toBe(1);
    });

    it("creates a new branch with autoSetupMerge enabled without leaking tracking config", () => {
        const repoPath = join(sourceDir, "repo-auto-merge");
        initRepo(repoPath);
        spawnSync("git", ["config", "--local", "branch.autoSetupMerge", "always"], {
            cwd: repoPath,
            stdio: "pipe",
        });

        const result = createWorkspace(sourceDir, "auto-merge-new");
        expect(result.created[0].action).toBe("worktree-new");
        const remote = spawnSync(
            "git",
            ["config", "--local", "--get-all", "branch.auto-merge-new.remote"],
            { cwd: repoPath, encoding: "utf-8" },
        );
        expect(remote.status).toBe(1);
    });

    it("handles EEXIST gracefully when workspace dir already exists", () => {
        initRepo(join(sourceDir, "repo-a"));
        writeFileSync(join(sourceDir, "config.yml"), "key: val");

        // Pre-create workspace dir
        const wsPath = getWorkspacePath(sourceDir, "pre-exist");
        mkdirSync(wsPath);

        // Atomic mkdir will throw EEXIST
        expect(() => createWorkspace(sourceDir, "pre-exist")).toThrow(
            /already exists/,
        );
    });
});

describe("assertWorkspaceBranch", () => {
    let repoPath: string;
    let branchWorkspaces: string[];

    beforeEach(() => {
        repoPath = join(tmpdir(), `wt-branch-guard-${randomUUID()}`);
        branchWorkspaces = [];
        initRepo(repoPath);
    });

    afterEach(() => {
        rmSync(getWorkspacePath(repoPath, "feature-login"), { recursive: true, force: true });
        for (const workspace of branchWorkspaces) {
            rmSync(workspace, { recursive: true, force: true });
        }
        rmSync(repoPath, { recursive: true, force: true });
    });

    function workspaceWithOrphan(branch: string, healthyName = "api", orphanName = "webapp") {
        const workspace = getWorkspacePath(repoPath, branch);
        branchWorkspaces.push(workspace);
        const git = (cwd: string, args: string[]): string => {
            const result = spawnSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" });
            expect(result.status, result.stderr).toBe(0);
            return result.stdout;
        };
        git(repoPath, ["worktree", "add", "-b", branch, workspace]);
        const sources = [repoPath];
        for (const name of [healthyName, orphanName]) {
            const source = join(repoPath, name);
            initRepo(source);
            git(source, ["worktree", "add", "-b", branch, join(workspace, name)]);
            sources.push(source);
        }
        const healthy = join(workspace, healthyName);
        const orphan = join(workspace, orphanName);
        const administration = [workspace, healthy, orphan].map((repository) => (
            resolve(repository, readFileSync(join(repository, ".git"), "utf-8")
                .replace(/^gitdir: /, "").trim())
        ));
        const removedRegistration = administration.pop()!;
        rmSync(removedRegistration, { recursive: true });

        const files = [workspace, healthy, orphan].flatMap((repository) => {
            writeFileSync(join(repository, "init.txt"), `dirty ${basename(repository)}`);
            writeFileSync(join(repository, "untracked.txt"), `untracked ${basename(repository)}`);
            return [".git", "init.txt", "untracked.txt"].map((name) => join(repository, name));
        });
        for (const source of sources) {
            files.push(...["HEAD", "index", "config"].map((name) => join(source, ".git", name)));
        }
        for (const directory of administration) {
            files.push(...["HEAD", "index", "gitdir", "commondir"].map((name) => join(directory, name)));
        }
        const capture = () => ({
            files: files.map((file) => {
                const { ino, uid, gid, mode } = lstatSync(file);
                return { file, contents: readFileSync(file), ino, uid, gid, mode };
            }),
            refs: sources.map((source) => git(source, ["for-each-ref", "--format=%(refname) %(objectname)"])),
            registrations: sources.map((source) => git(source, ["worktree", "list", "--porcelain"])),
            orphanRegistrationPresent: existsSync(removedRegistration),
        });
        return { workspace, healthy, orphan, sources, removedRegistration, capture, git };
    }

    describe("startup detection with unreachable immediate child metadata", () => {
        it.each([
            ["ENOTDIR", "isWorktreeWorkspace", isWorktreeWorkspace, false],
            ["ENOTDIR", "detectWorktreeWorkspaceBranch", detectWorktreeWorkspaceBranch, null],
            ["ENOENT", "isWorktreeWorkspace", isWorktreeWorkspace, false],
            ["ENOENT", "detectWorktreeWorkspaceBranch", detectWorktreeWorkspaceBranch, null],
        ] as const)("skips an immediate %s child during startup detection with %s", (kind, _name, detect, expected) => {
            const holder = getWorkspacePath(repoPath, "recorded-gitdir-holder");
            branchWorkspaces.push(holder);
            const added = spawnSync("git", ["worktree", "add", "-b", "recorded-gitdir-holder", holder], {
                cwd: repoPath, encoding: "utf-8", stdio: "pipe",
            });
            expect(added.status, added.stderr).toBe(0);
            expect(lstatSync(join(holder, ".git")).isFile()).toBe(true);

            const orphan = join(repoPath, "orphan");
            mkdirSync(orphan);
            const recorded = kind === "ENOTDIR"
                ? join(holder, ".git", "worktrees", "orphan")
                : join(repoPath, "missing-administration", "orphan\u001b[31m\u202e");
            writeFileSync(join(orphan, ".git"), `gitdir: ${recorded}\n`);
            writeFileSync(join(orphan, "untracked.txt"), "orphan operator work");
            writeFileSync(join(repoPath, "init.txt"), "uncommitted root work");
            const sibling = join(repoPath, "sibling");
            mkdirSync(sibling);
            writeFileSync(join(sibling, "untracked.txt"), "sibling operator work");
            const files = [
                join(repoPath, "init.txt"),
                join(repoPath, ".git", "HEAD"),
                join(repoPath, ".git", "index"),
                join(repoPath, ".git", "config"),
                join(holder, ".git"),
                join(orphan, ".git"),
                join(orphan, "untracked.txt"),
                join(sibling, "untracked.txt"),
            ];
            const holderRegistration = resolve(holder, readFileSync(join(holder, ".git"), "utf-8")
                .replace(/^gitdir: /, "").trim());
            files.push(...["HEAD", "index", "gitdir", "commondir"].map((name) => join(holderRegistration, name)));
            const before = files.map((file) => readFileSync(file));
            const stderr: string[] = [];
            const originalWrite = process.stderr.write;
            process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
            try {
                expect(detect(repoPath), "an ordinary root stays usable when only its child metadata is unreachable")
                    .toBe(expected);
                expect(detect(repoPath)).toBe(expected);
            } finally {
                process.stderr.write = originalWrite;
            }
            expect(files.map((file) => readFileSync(file)), "startup detection preserves Git metadata and operator files")
                .toEqual(before);
            const notice = stderr.join("");
            expect(notice).toContain("Skipping nested Git repository");
            expect(notice).toContain(JSON.stringify(orphan));
            if (kind === "ENOTDIR") {
                expect(notice).toContain(JSON.stringify(recorded));
            } else {
                expect(notice).toContain(JSON.stringify(join(repoPath, "missing-administration")).slice(1, -1));
                expect(notice).toContain("\\u001b");
                expect(notice).toContain("\\u202e");
                expect(notice).not.toContain("\u001b");
                expect(notice).not.toContain("\u202e");
            }
            expect(notice.split("Skipping nested Git repository").length - 1).toBe(1);
        });

        function rootlessStartupWorkspace(branch: string) {
            const source = join(repoPath, `source-${branch}`);
            mkdirSync(source);
            const sources = [join(source, "healthy"), join(source, "orphan")];
            for (const repository of sources) initRepo(repository);
            const { workspacePath: workspace } = createWorkspace(source, branch);
            branchWorkspaces.push(workspace);
            const healthy = join(workspace, "healthy");
            const orphan = join(workspace, "orphan");
            const administration = [healthy, orphan].map((repository) => (
                resolve(repository, readFileSync(join(repository, ".git"), "utf-8")
                    .replace(/^gitdir: /, "").trim())
            ));
            const git = (cwd: string, args: string[]): string => {
                const result = spawnSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" });
                expect(result.status, result.stderr).toBe(0);
                return result.stdout;
            };
            const sibling = join(workspace, "ordinary-sibling");
            mkdirSync(sibling);
            writeFileSync(join(sibling, "untracked.txt"), "uncommitted sibling work");
            const files = [join(sibling, "untracked.txt")];
            for (const repository of [healthy, orphan]) {
                writeFileSync(join(repository, "init.txt"), `dirty ${basename(repository)}`);
                writeFileSync(join(repository, "untracked.txt"), `untracked ${basename(repository)}`);
                files.push(...[".git", "init.txt", "untracked.txt"].map((name) => join(repository, name)));
            }
            writeFileSync(join(healthy, "staged.txt"), "staged healthy work");
            git(healthy, ["add", "staged.txt"]);
            files.push(join(healthy, "staged.txt"));
            for (const repository of [repoPath, ...sources]) {
                files.push(...["HEAD", "index", "config"].map((name) => join(repository, ".git", name)));
            }
            for (const directory of administration) {
                files.push(...["HEAD", "index", "gitdir", "commondir"].map((name) => join(directory, name)));
            }
            const capture = () => ({
                files: files.filter((file) => existsSync(file)).map((file) => {
                    const observed = lstatSync(file);
                    const { ino, uid, gid, mode } = observed;
                    const contents = observed.isDirectory() ? readdirSync(file) : readFileSync(file);
                    return { file, contents, ino, uid, gid, mode };
                }),
                refs: sources.map((repository) => git(repository, ["for-each-ref", "--format=%(refname) %(objectname)"])),
                registrations: sources.map((repository) => git(repository, ["worktree", "list", "--porcelain"])),
            });
            return { workspace, healthy, orphan, administration, capture, git };
        }

        it.each(["ENOENT", "ENOTDIR"] as const)("keeps a healthy collection usable beside an immediate %s orphan", (kind) => {
            const branch = `startup-${kind.toLowerCase()}`;
            const { workspace, healthy, orphan, administration, capture, git } = rootlessStartupWorkspace(branch);
            rmSync(administration[1], { recursive: true });
            const recorded = kind === "ENOTDIR"
                ? join(healthy, ".git", "worktrees", "orphan")
                : join(workspace, "missing-administration", "orphan");
            expect(lstatSync(join(healthy, ".git")).isFile()).toBe(true);
            overwriteGitFixtureFile(join(orphan, ".git"), `gitdir: ${recorded}\n`);
            const before = capture();
            const stderr: string[] = [];
            const originalWrite = process.stderr.write;
            process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
            try {
                expect(isWorktreeWorkspace(workspace)).toBe(true);
                expect(detectWorktreeWorkspaceBranch(workspace)).toBe(branch);
                expect(detectWorktreeWorkspaceBranch(workspace)).toBe(branch);
            } finally {
                process.stderr.write = originalWrite;
            }
            expect(capture(), "detection preserves files, indexes, refs and registrations").toEqual(before);
            expect(existsSync(administration[1]), "detection does not recreate the orphan registration").toBe(false);
            expect(git(healthy, ["status", "--short"])).toContain("A  staged.txt");
            expect(git(healthy, ["status", "--short"])).toContain(" M init.txt");
            const notice = stderr.join("");
            expect(notice).toContain("Skipping nested Git repository");
            expect(notice).toContain(JSON.stringify(orphan));
            expect(notice).toContain(JSON.stringify(recorded));
            expect(notice).not.toContain(JSON.stringify(healthy));
            expect(notice.split("Skipping nested Git repository").length - 1).toBe(1);
        });

        it.each(["ENOENT", "ENOTDIR"] as const)("still refuses a collection when a source registers its immediate %s orphan", (kind) => {
            const { workspace, healthy, orphan, capture } = rootlessStartupWorkspace(`registered-${kind.toLowerCase()}`);
            const recorded = kind === "ENOTDIR"
                ? join(healthy, ".git", "worktrees", "orphan")
                : join(workspace, "missing-administration", "orphan");
            overwriteGitFixtureFile(join(orphan, ".git"), `gitdir: ${recorded}\n`);
            const before = capture();
            for (const detect of [isWorktreeWorkspace, detectWorktreeWorkspaceBranch]) {
                expect(() => detect(workspace)).toThrow(DamagedWorkspaceMetadataError);
            }
            expect(capture(), "a source registration is neither hidden nor changed by skipping its child").toEqual(before);
        });

        it.each(["ENOENT", "ENOTDIR"] as const)("refuses an unreachable %s root instead of treating it as an ordinary directory", (kind) => {
            const { workspacePath: workspace } = createWorkspace(repoPath, `unreachable-root-${kind.toLowerCase()}`);
            branchWorkspaces.push(workspace);
            const rootGit = join(workspace, ".git");
            const registration = resolve(workspace, readFileSync(rootGit, "utf-8").replace(/^gitdir: /, "").trim());
            const recorded = kind === "ENOTDIR"
                ? join(workspace, ".git", "worktrees", "root")
                : join(workspace, "missing-administration", "root");
            overwriteGitFixtureFile(rootGit, `gitdir: ${recorded}\n`);
            writeFileSync(join(workspace, "init.txt"), "uncommitted root work");
            const files = [rootGit, join(workspace, "init.txt"), ...["HEAD", "index", "gitdir", "commondir"].map((name) => join(registration, name))];
            const before = files.map((file) => readFileSync(file));
            const stderr: string[] = [];
            const originalWrite = process.stderr.write;
            process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
            try {
                expect(() => isWorktreeWorkspace(workspace)).toThrow();
                expect(() => detectWorktreeWorkspaceBranch(workspace)).toThrow();
            } finally {
                process.stderr.write = originalWrite;
            }
            expect(files.map((file) => readFileSync(file))).toEqual(before);
            expect(stderr.join(""), "required root metadata is never reported as a skipped child")
                .not.toContain("Skipping nested Git repository");
        });

        it("still refuses healthy worktree and ordinary repository children in one collection", () => {
            const { workspace, orphan, administration, capture } = rootlessStartupWorkspace("valid-mixed-children");
            rmSync(administration[1], { recursive: true });
            rmSync(join(orphan, ".git"));
            initRepo(orphan);
            const before = capture();
            const metadata = ["HEAD", "index", "config"].map((name) => join(orphan, ".git", name));
            const beforeMetadata = metadata.map((file) => readFileSync(file));
            expect(() => isWorktreeWorkspace(workspace)).toThrow("mixture of worktrees and regular repositories");
            expect(() => detectWorktreeWorkspaceBranch(workspace)).toThrow("mixture of worktrees and regular repositories");
            expect(capture()).toEqual(before);
            expect(metadata.map((file) => readFileSync(file))).toEqual(beforeMetadata);
        });

        it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("still refuses an immediate child with unreadable reachable metadata", () => {
            const child = join(repoPath, "unreadable-child");
            initRepo(child);
            const gitMetadata = join(child, ".git");
            const savedMetadata = `${gitMetadata}.saved`;
            renameSync(gitMetadata, savedMetadata);
            writeFileSync(gitMetadata, `gitdir: ${savedMetadata}\n`);
            const metadata = readFileSync(gitMetadata);
            chmodSync(gitMetadata, 0o000);
            try {
                expect(() => isWorktreeWorkspace(repoPath)).toThrow();
                expect(() => detectWorktreeWorkspaceBranch(repoPath)).toThrow();
            } finally {
                chmodSync(gitMetadata, 0o644);
            }
            expect(readFileSync(gitMetadata)).toEqual(metadata);
        });
    });

    describe("existing workspace readiness with independent branches", () => {
        it("classifies an ordinary source repository separately from worktree workspaces", () => {
            expect(isWorktreeWorkspace(repoPath)).toBe(false);
            expect(isWorktreeWorkspace(join(repoPath, "absent"))).toBe(false);
        });

        it("accepts the PAY root and independently committed webapp while excluding its orphaned api", () => {
            const { workspace, healthy, orphan, capture, git } = workspaceWithOrphan(
                "DEV-208-29", "pay-webapp", "pay-api",
            );
            git(healthy, ["switch", "-c", "DEV-208-29-urs"]);
            git(healthy, ["add", "init.txt"]);
            git(healthy, ["commit", "-m", "independent webapp work"]);
            writeFileSync(join(healthy, "init.txt"), "unstaged webapp work");
            writeFileSync(join(healthy, "staged.txt"), "staged webapp work");
            git(healthy, ["add", "staged.txt"]);
            const before = capture();
            const stderr: string[] = [];
            const originalWrite = process.stderr.write;
            process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
            try {
                expect(isWorktreeWorkspace(workspace)).toBe(true);
                expect(() => assertWorkspaceReady(workspace, spawnSync, repoPath)).not.toThrow();
            } finally {
                process.stderr.write = originalWrite;
            }
            expect(capture(), "acceptance preserves files, indexes, refs and worktree registrations").toEqual(before);
            expect(git(healthy, ["status", "--short"])).toContain("A  staged.txt");
            expect(git(healthy, ["status", "--short"])).toContain(" M init.txt");
            const notice = stderr.join("");
            expect(notice).toContain("Skipping nested Git repository");
            expect(notice).toContain(JSON.stringify(orphan));
            expect(notice).not.toContain(JSON.stringify(healthy));
        });

        it("accepts a root branch that also differs from the workspace directory alias", () => {
            const { workspace, healthy, capture, git } = workspaceWithOrphan("DEV-208-29");
            git(workspace, ["switch", "-c", "root-independent"]);
            git(healthy, ["switch", "-c", "child-independent"]);
            const before = capture();
            expect(isWorktreeWorkspace(workspace)).toBe(true);
            expect(() => assertWorkspaceReady(workspace, spawnSync, repoPath)).not.toThrow();
            expect(capture()).toEqual(before);
        });

        it("accepts independent branches in a rootless multi-repository workspace", () => {
            const source = join(repoPath, "rootless-source");
            mkdirSync(source);
            initRepo(join(source, "frontend"));
            initRepo(join(source, "backend"));
            const { workspacePath: workspace } = createWorkspace(source, "directory-alias");
            branchWorkspaces.push(workspace);
            const backend = join(workspace, "backend");
            expect(spawnSync("git", ["switch", "-c", "backend-independent"], {
                cwd: backend, encoding: "utf-8", stdio: "pipe",
            }).status).toBe(0);
            const repositories = [join(workspace, "frontend"), backend];
            const before = repositories.map((repository) => ({
                metadata: readFileSync(join(repository, ".git")),
                branch: spawnSync("git", ["symbolic-ref", "HEAD"], { cwd: repository, encoding: "utf-8" }).stdout,
                head: spawnSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf-8" }).stdout,
            }));
            expect(isWorktreeWorkspace(workspace)).toBe(true);
            expect(() => assertWorkspaceReady(workspace, spawnSync, source)).not.toThrow();
            expect(repositories.map((repository) => ({
                metadata: readFileSync(join(repository, ".git")),
                branch: spawnSync("git", ["symbolic-ref", "HEAD"], { cwd: repository, encoding: "utf-8" }).stdout,
                head: spawnSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf-8" }).stdout,
            }))).toEqual(before);
        });

        it("includes a healthy tracked gitlink on an independent branch when execution admits gitlinks", () => {
            const { workspace, healthy, capture, git } = workspaceWithOrphan("gitlink-alias", "pay-webapp", "pay-api");
            git(healthy, ["switch", "-c", "webapp-independent"]);
            const childHead = git(healthy, ["rev-parse", "HEAD"]).trim();
            git(workspace, ["update-index", "--add", "--cacheinfo", `160000,${childHead},pay-webapp`]);
            const before = capture();
            expect(isWorktreeWorkspace(workspace)).toBe(true);
            expect(() => assertWorkspaceReady(workspace, spawnSync, repoPath, { allowTrackedGitlinks: true }))
                .not.toThrow();
            expect(capture()).toEqual(before);
        });

        it("refuses a missing workspace instead of admitting a session", () => {
            expect(() => assertWorkspaceReady(join(repoPath, "missing"), spawnSync, repoPath))
                .toThrow("no longer exists");
        });

        it("still refuses a workspace belonging to another source repository", () => {
            const foreignSource = join(repoPath, "foreign-source");
            initRepo(foreignSource);
            const workspace = getWorkspacePath(repoPath, "foreign-alias");
            branchWorkspaces.push(workspace);
            const created = spawnSync("git", ["worktree", "add", "-b", "foreign-branch", workspace], {
                cwd: foreignSource, encoding: "utf-8", stdio: "pipe",
            });
            expect(created.status, created.stderr).toBe(0);
            const metadata = readFileSync(join(workspace, ".git"));
            expect(() => assertWorkspaceReady(workspace, spawnSync, repoPath))
                .toThrow("is not owned by source repository");
            expect(readFileSync(join(workspace, ".git"))).toEqual(metadata);
        });

        it("still refuses malformed registration metadata in classifier and readiness", () => {
            const { workspacePath: workspace } = createWorkspace(repoPath, "malformed-registration");
            branchWorkspaces.push(workspace);
            const gitDirectory = resolve(workspace, readFileSync(join(workspace, ".git"), "utf-8")
                .replace(/^gitdir: /, "").trim());
            writeFileSync(join(gitDirectory, "gitdir"), join(repoPath, ".git"));
            const malformed = readFileSync(join(gitDirectory, "gitdir"));
            expect(() => isWorktreeWorkspace(workspace)).toThrow(/inspect|metadata|owned/);
            expect(() => assertWorkspaceReady(workspace, spawnSync, repoPath)).toThrow(/inspect|metadata|owned/);
            expect(readFileSync(join(gitDirectory, "gitdir"))).toEqual(malformed);
        });

        it.each(["exit", "spawn", "empty"] as const)("refuses unreadable branch observations (%s)", (failure) => {
            const { workspacePath: workspace } = createWorkspace(repoPath, "unreadable-branch");
            branchWorkspaces.push(workspace);
            const runner = vi.fn(() => ({
                pid: failure === "spawn" ? 0 : 1,
                output: [null, "", "branch unavailable"],
                stdout: "",
                stderr: "branch unavailable",
                status: failure === "exit" ? 128 : failure === "spawn" ? null : 0,
                signal: null,
                ...(failure === "spawn" ? { error: Object.assign(new Error("spawnSync git EACCES"), { code: "EACCES" }) } : {}),
            })) as unknown as typeof spawnSync;
            const metadata = readFileSync(join(workspace, ".git"));
            expect(() => assertWorkspaceReady(workspace, runner, repoPath)).toThrow("Unable to determine worktree branch");
            expect(runner).toHaveBeenCalled();
            expect(readFileSync(join(workspace, ".git"))).toEqual(metadata);
        });

        it("refuses replacement metadata written while a branch is being observed", () => {
            const { workspacePath: workspace } = createWorkspace(repoPath, "readiness-replacement");
            branchWorkspaces.push(workspace);
            const metadata = join(workspace, ".git");
            const previous = `${metadata}.previous`;
            const contents = readFileSync(metadata);
            let replaced = false;
            const runner = vi.fn((...args: Parameters<typeof spawnSync>) => {
                const result = spawnSync(...args);
                if (!replaced) {
                    renameSync(metadata, previous);
                    writeFileSync(metadata, contents);
                    replaced = true;
                }
                return result;
            }) as unknown as typeof spawnSync;
            expect(() => assertWorkspaceReady(workspace, runner, repoPath)).toThrow(/changed|metadata|inspect/i);
            expect(replaced).toBe(true);
            expect(readFileSync(metadata), "a rejected observation does not remove the replacement metadata").toEqual(contents);
            expect(readFileSync(previous)).toEqual(contents);
        });

        it("refuses a foreign child through the CLI before offering destructive content repair", () => {
            const childSource = join(repoPath, "api");
            initRepo(childSource);
            const branch = "foreign-child-admission";
            const { workspacePath: workspace } = createWorkspace(repoPath, branch);
            branchWorkspaces.push(workspace);
            const child = join(workspace, "api");
            const removed = spawnSync("git", ["worktree", "remove", "--force", child], {
                cwd: childSource, encoding: "utf-8", stdio: "pipe",
            });
            expect(removed.status, removed.stderr).toBe(0);
            initRepo(child);
            writeFileSync(join(child, "foreign-history.txt"), "unique history, only in this repository");
            for (const args of [["add", "foreign-history.txt"], ["commit", "-m", "foreign-only history"]]) {
                const result = spawnSync("git", args, { cwd: child, encoding: "utf-8", stdio: "pipe" });
                expect(result.status, result.stderr).toBe(0);
            }
            writeFileSync(join(child, "init.txt"), "unstaged foreign changes");
            writeFileSync(join(child, "staged.txt"), "staged foreign changes");
            expect(spawnSync("git", ["add", "staged.txt"], { cwd: child, stdio: "pipe" }).status).toBe(0);
            writeFileSync(join(child, "untracked.txt"), "untracked foreign work");
            const foreignMetadata = join(child, ".git");
            const capture = () => {
                const files = (readdirSync(foreignMetadata, { recursive: true }) as string[])
                    .map((name) => join(foreignMetadata, name)).filter((file) => lstatSync(file).isFile()).sort();
                files.push(...["init.txt", "foreign-history.txt", "staged.txt", "untracked.txt"].map((name) => join(child, name)));
                return files.map((file) => {
                    const { ino, uid, gid, mode } = lstatSync(file);
                    return { file, ino, uid, gid, mode, contents: readFileSync(file) };
                });
            };
            const before = capture();
            const cliEnvironment = { ...process.env };
            delete cliEnvironment.VITEST;
            const cli = spawnSync(process.execPath, [
                "--import", import.meta.resolve("tsx"), resolve("src/index.ts"),
                `@${branch}`, "profile", "list",
            ], {
                cwd: repoPath, input: "y\n", env: cliEnvironment,
                encoding: "utf-8", stdio: "pipe", timeout: 120000,
            });
            const output = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
            expect(cli.status, output).toBe(1);
            expect(output).toMatch(/contains unmanaged Git repository|not owned by/);
            expect(output).not.toContain("Stash content and recreate as proper worktrees?");
            expect(output).not.toContain("Found 1 broken worktree(s)");
            expect(capture(), "refusal leaves the foreign history, refs, index and working files intact").toEqual(before);
        });

        it("creates a newly added source child through the CLI without changing existing independent branches", () => {
            const existingSource = join(repoPath, "existing-child");
            initRepo(existingSource);
            const branch = "new-child-admission";
            const { workspacePath: workspace } = createWorkspace(repoPath, branch);
            branchWorkspaces.push(workspace);
            const existingChild = join(workspace, "existing-child");
            for (const [repository, independentBranch] of [
                [workspace, "root-independent"], [existingChild, "child-independent"],
            ]) {
                const result = spawnSync("git", ["switch", "-c", independentBranch], {
                    cwd: repository, encoding: "utf-8", stdio: "pipe",
                });
                expect(result.status, result.stderr).toBe(0);
            }
            writeFileSync(join(existingChild, "independent.txt"), "existing independent history");
            for (const args of [["add", "independent.txt"], ["commit", "-m", "independent child history"]]) {
                const result = spawnSync("git", args, { cwd: existingChild, encoding: "utf-8", stdio: "pipe" });
                expect(result.status, result.stderr).toBe(0);
            }
            const preservedFiles = [workspace, existingChild].flatMap((repository) => {
                writeFileSync(join(repository, "init.txt"), `dirty ${basename(repository)}`);
                writeFileSync(join(repository, "untracked.txt"), `untracked ${basename(repository)}`);
                const management = resolve(repository, readFileSync(join(repository, ".git"), "utf-8")
                    .replace(/^gitdir: /, "").trim());
                return [".git", "init.txt", "untracked.txt"].map((name) => join(repository, name))
                    .concat(["HEAD", "index", "gitdir", "commondir"].map((name) => join(management, name)));
            });
            preservedFiles.push(join(existingChild, "independent.txt"));
            const capture = () => ({
                files: preservedFiles.map((file) => {
                    const { ino, uid, gid, mode } = lstatSync(file);
                    return { file, ino, uid, gid, mode, contents: readFileSync(file) };
                }),
                refs: [repoPath, existingSource].map((source) => spawnSync("git", [
                    "for-each-ref", "--format=%(refname) %(objectname)",
                ], { cwd: source, encoding: "utf-8", stdio: "pipe" }).stdout),
                registrations: [repoPath, existingSource].map((source) => spawnSync("git", [
                    "worktree", "list", "--porcelain",
                ], { cwd: source, encoding: "utf-8", stdio: "pipe" }).stdout),
            });
            const newSource = join(repoPath, "new-child");
            initRepo(newSource);
            const before = capture();
            const cliEnvironment = { ...process.env };
            delete cliEnvironment.VITEST;
            const cli = spawnSync(process.execPath, [
                "--import", import.meta.resolve("tsx"), resolve("src/index.ts"),
                `@${branch}`, "profile", "list",
            ], {
                cwd: repoPath, input: "y\n", env: cliEnvironment,
                encoding: "utf-8", stdio: "pipe", timeout: 120000,
            });
            const output = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
            expect(cli.status, output).toBe(0);
            expect(output).toContain("Using existing workspace:");
            expect(output).not.toContain("Stash content and recreate as proper worktrees?");
            expect(capture(), "adding a missing child preserves each existing checkout").toEqual(before);
            const newChild = join(workspace, "new-child");
            expect(isValidWorktree(newChild, newSource)).toBe(true);
            const newBranch = spawnSync("git", ["symbolic-ref", "--short", "HEAD"], {
                cwd: newChild, encoding: "utf-8", stdio: "pipe",
            });
            expect(newBranch.status, newBranch.stderr).toBe(0);
            expect(newBranch.stdout.trim()).toBe(branch);
            expect(readFileSync(join(newChild, "init.txt"), "utf-8")).toBe("init");
        });
    });

    it("accepts only the exact checked-out branch", () => {
        const current = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
            cwd: repoPath,
            encoding: "utf-8",
        }).stdout.trim();
        expect(() => assertWorkspaceBranch(repoPath, current)).not.toThrow();
        expect(detectWorktreeWorkspaceBranch(repoPath)).toBeNull();
        expect(() => assertWorkspaceBranch(repoPath, "feature/login"))
            .toThrow("not 'feature/login'");
    });

    it("rejects a missing workspace before session registration or removal", () => {
        const missing = join(repoPath, "missing");
        expect(() => assertWorkspaceBranch(missing, "feature"))
            .toThrow("no longer exists");
    });

    it("rejects branch names that collide to the same workspace directory", () => {
        const slashBranch = getWorkspacePath(repoPath, "feature/login");
        const dashBranch = getWorkspacePath(repoPath, "feature-login");
        expect(slashBranch).toBe(dashBranch);

        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", dashBranch, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });

        expect(() => assertWorkspaceBranch(slashBranch, "feature/login"))
            .toThrow("belongs to branch 'feature-login'");
    });

    // The operator's shape, end to end: a worktree workspace holding a tracked gitlink that is
    // itself a registered worktree, whose management `gitdir` names a path this machine cannot
    // resolve. That happens whenever `git worktree add` runs inside the container — the file
    // records /project/<workspace>-<hash>, which the Windows host reads as C:\project\... and
    // cannot stat.
    //
    // Driven through detectWorktreeWorkspaceBranch rather than the classifier, because the defect
    // was that the WHOLE call failed: `ccc <workspace> --resume` was refused outright. A unit test
    // on the classifier alone would have passed before the fix, since the escape hatch it needed
    // was already written — it was just unreachable, the errno arriving wrapped with no `code`.
    it("skips a nested repository whose Git metadata names an unreachable path", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-nested-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        const nestedPath = join(workspace, "services", "nested-api");
        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", nestedPath, "-b", "nested-branch"], { cwd: nestedSource, stdio: "pipe" });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        const management = join(nestedSource, ".git", "worktrees", "nested-api", "gitdir");
        expect(existsSync(management), "the nested worktree must really be registered").toBe(true);
        writeFileSync(management, "/project/unreachable-workspace-abc123/services/nested-api/.git\n");

        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: any) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        try {
            expect(detectWorktreeWorkspaceBranch(workspace), "an unreachable nested repository must not refuse the workspace")
                .toBe("feature-login");
            // Twice, because the scan runs more than once per invocation and a line repeated
            // every time is a line operators learn to skim past.
            detectWorktreeWorkspaceBranch(workspace);
        } finally {
            process.stderr.write = originalWrite;
        }
        // Skipped, not silent: the run now succeeds while managing less than the workspace holds,
        // and the operator has to be able to tell that from a run with nothing nested in it.
        rmSync(nestedSource, { recursive: true, force: true });

        const notice = stderr.join("");
        expect(notice).toContain("Skipping nested Git repository");
        expect(notice.split("Skipping nested Git repository").length - 1, "once, not once per scan").toBe(1);
        // The path Git recorded, in full. Asserting on the errno's own `path` instead would have
        // pinned whichever ancestor realpath gave up at, which is `/project/unreachable-...` only
        // on a machine where `/project` exists — this container, not the ubuntu-latest CI runner.
        expect(notice, "and it must name the path that could not be resolved")
            .toContain("/project/unreachable-workspace-abc123/services/nested-api/.git");
    });

    // A nested repository ccc declines to manage must not become one it will delete. Before the
    // skip existed the scan aborted the command outright, so `--force` could never reach this
    // content; the skip removed that accident and this is the guard that replaces it.
    it("warns before deleting a workspace holding a repository it could not inspect, and -f goes through", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-remove-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        // POSIX permits the hostile filename; Win32 uses a valid name and the portable
        // presenter test below retains the same control-character escaping contract.
        const nestedName = process.platform === "win32" ? "nested-api" : `nested-api${String.fromCharCode(0x1b)}[31m`;
        const nestedPath = join(workspace, "services", nestedName);
        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", nestedPath, "-b", "nested-branch"], { cwd: nestedSource, stdio: "pipe" });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/${nestedName}`,
        ], { cwd: workspace, stdio: "pipe" });
        const uncommitted = join(nestedPath, "UNCOMMITTED-WORK.txt");
        writeFileSync(uncommitted, "work that has never left this machine");

        const managementRoot = join(nestedSource, ".git", "worktrees");
        writeFileSync(
            join(managementRoot, readdirSync(managementRoot)[0], "gitdir"),
            "/nosuchroot-zzz/ws/services/nested-api/.git\n",
        );

        const originalWrite = process.stderr.write;
        process.stderr.write = (() => true) as typeof process.stderr.write;
        let warned;
        let forced;
        try {
            // Without -f: the operator's one chance to know, before anything is lost.
            warned = removeWorkspace(repoPath, "feature-login");
            expect(warned.removed, "nothing is removed while the operator has not said so").toEqual([]);
            // Named for what it is. This one is a linked worktree of an unrelated repository
            // whose back-link was broken above, and calling that "a repository ccc does not
            // manage" told the operator their only option was -f -- which deletes a checkout
            // that relinking would have kept.
            expect(warned.errors.join(" ")).toContain("linked Git worktree whose registration is broken");
            expect(warned.errors.join(" ")).toContain("git worktree repair");
            expect(warned.errors.join(" ")).toContain("nested-api");
            expect(warned.errors.join(" "), "the warning reaches a terminal too")
                .not.toContain(String.fromCharCode(0x1b));
            if (process.platform !== "win32") expect(warned.errors.join(" ")).toContain("\\u001b");
            // The exact phrase, not just "-f": the workspace path contains a UUID, so a bare
            // toContain("-f") passes on the path and would have let the advice disappear.
            expect(warned.errors.join(" "), "and it must name the way through")
                .toContain("re-run with -f");
            expect(existsSync(uncommitted), "and nothing is lost yet").toBe(true);

            // With -f: a command that removes a workspace removes what is inside it.
            forced = removeWorkspace(repoPath, "feature-login", { force: true });
        } finally {
            process.stderr.write = originalWrite;
            rmSync(nestedSource, { recursive: true, force: true });
        }

        expect(forced.errors, "-f is the operator saying they know").toEqual([]);
        expect(forced.removed.length).toBeGreaterThan(0);
        expect(existsSync(workspace), "the workspace is gone").toBe(false);
    });

    it("escapes hostile removal paths even when the host cannot create those filenames", () => {
        const hostile = `/workspace/services/nested-api\u001b[31m\u202e\u0007`;
        const refusal = unmanagedPathRefusal(hostile, "broken-worktree");
        expect(refusal).toContain("\\u001b");
        expect(refusal).toContain("\\u202e");
        expect(refusal).toContain("\\u0007");
        expect(refusal).not.toContain("\u001b");
        expect(refusal).not.toContain("\u202e");
        expect(refusal).not.toContain("\u0007");
        expect(refusal).toContain("git worktree repair");
        expect(refusal).toContain("re-run with -f");
    });

    // The third deliberate refusal. The other two are pinned by the tests around this one; this
    // one had no test anywhere in the repository, so a mutation softening it shipped green.
    it("still refuses a nested repository that escapes its parent through a symlinked component", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const outside = join(tmpdir(), `wt-outside-${randomUUID()}`);
        mkdirSync(join(outside, "nested-api"), { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: join(outside, "nested-api"), stdio: "pipe" });

        directorySymlink(outside, join(workspace, "services"));
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        try {
            expect(() => detectWorktreeWorkspaceBranch(workspace))
                .toThrow(/escapes its parent repository/);
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });

    // Measured from a real workspace: another tool deleted `.git/worktrees/<name>` in a nested
    // repository's SOURCE, and every `ccc @<branch>` afterwards died with "not owned by its
    // parent or a registered worktree" — naming a submodule-ownership problem that did not
    // exist, over a checkout whose files were entirely intact, and taking the healthy sibling
    // repositories in the same workspace down with it.
    it("skips a nested worktree whose registration was deleted instead of failing the workspace", () => {
        const { workspace, healthy, orphan, sources, removedRegistration, capture } = workspaceWithOrphan("feature-orphan");
        const before = capture();
        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        try {
            expect(detectWorktreeWorkspaceBranch(workspace)).toBe("feature-orphan");
            expect(() => assertWorkspaceBranch(workspace, "feature-orphan", spawnSync, repoPath)).not.toThrow();
        } finally {
            process.stderr.write = originalWrite;
        }
        expect(capture(), "detection and assertion do not change files, metadata, indexes or branches").toEqual(before);

        const notice = stderr.join("");
        expect(notice, "the operator has to be told which directory was dropped").toContain("Skipping nested Git repository");
        expect(notice).toContain(JSON.stringify(orphan));
        expect(notice, "and must not be told it is an ownership problem")
            .not.toContain("not owned by its parent");
        expect(notice, "the healthy sibling must not be dropped").not.toContain(JSON.stringify(healthy));

        // Mount preparation intentionally normalizes the healthy .git links; it must still
        // include their verified sources and leave the excluded checkout alone.
        const mounts = getWorktreeGitMounts(workspace, true, "/project/resume-feature-orphan");
        expect(mounts.some((mount) => mount.hostPath === join(repoPath, ".git"))).toBe(true);
        expect(mounts.some((mount) => mount.hostPath === join(sources[1], ".git"))).toBe(true);
        expect(mounts.some((mount) => mount.hostPath === join(sources[2], ".git"))).toBe(false);
        expect(readFileSync(join(orphan, ".git"))).toEqual(before.files.find((file) => file.file === join(orphan, ".git"))!.contents);
        expect(readFileSync(join(orphan, "init.txt"), "utf-8")).toBe("dirty webapp");
        expect(readFileSync(join(orphan, "untracked.txt"), "utf-8")).toBe("untracked webapp");
        expect(existsSync(removedRegistration)).toBe(false);
    });

    it("reports the observed root and healthy branch conflict while excluding an orphaned repository", () => {
        const { workspace, healthy, orphan, capture, git } = workspaceWithOrphan("branch-conflict");
        git(healthy, ["switch", "-c", "wrong-branch"]);
        const before = capture();
        let failure: unknown;
        try {
            detectWorktreeWorkspaceBranch(workspace);
        } catch (error) {
            failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        const message = (failure as Error).message;
        expect(message).toMatch(/^Workspace repositories do not share one checked-out branch\./);
        const rootRow = message.split("\n").find((line) => line.includes(JSON.stringify(workspace)));
        const healthyRow = message.split("\n").find((line) => line.includes(JSON.stringify(healthy)));
        expect(rootRow).toContain(JSON.stringify(basename(workspace)));
        expect(rootRow).toContain('"branch-conflict"');
        expect(healthyRow).toContain('"api"');
        expect(healthyRow).toContain('"wrong-branch"');
        expect(message).not.toContain(orphan);
        expect(message).not.toContain('"webapp"');
        expect(message).toContain("git status --short --branch");
        expect(capture(), "refusal preserves operator files and Git state").toEqual(before);
    });

    it.skipIf(process.platform === "win32")("escapes a control-character repository path and preserves its observed Unicode branch", () => {
        const name = "api\u001b[31m";
        const branch = "수정-브랜치";
        const { workspace, healthy, capture, git } = workspaceWithOrphan("hostile-branch", name);
        git(healthy, ["switch", "-c", branch]);
        const before = capture();
        let failure: unknown;
        try {
            detectWorktreeWorkspaceBranch(workspace);
        } catch (error) {
            failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        const message = (failure as Error).message;
        expect(message).toMatch(/^Workspace repositories do not share one checked-out branch\./);
        expect(message).toContain(JSON.stringify(name));
        expect(message).toContain(JSON.stringify(healthy));
        expect(message).toContain(JSON.stringify(branch));
        expect(message).not.toContain("\u001b");
        expect(capture()).toEqual(before);
    });

    // The sibling case, reported from the same machine: a submodule whose gitdir under
    // `.git/modules/` was deleted. Different cause, identical shape — a gitfile naming a
    // directory that is not there — and it must degrade the same way rather than abort.
    it("skips a nested repository whose submodule gitdir was deleted", () => {
        const workspace = getWorkspacePath(repoPath, "feature-submodule");
        spawnSync("git", ["branch", "feature-submodule"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-submodule"], { cwd: repoPath, stdio: "pipe" });

        // A healthy sibling alongside the broken one, as the reported workspace had: without
        // it the workspace has no usable nested repository at all, which is a different
        // failure and not the one under test.
        for (const name of ["api", "webapp"]) {
            const source = join(repoPath, name);
            mkdirSync(source, { recursive: true });
            for (const args of [
                ["init"],
                ["config", "user.email", "t@example.com"],
                ["config", "user.name", "t"],
                ["commit", "--allow-empty", "-m", "init"],
            ]) spawnSync("git", args, { cwd: source, stdio: "pipe" });
            spawnSync("git", ["worktree", "add", join(workspace, name), "-b", "feature-submodule"], {
                cwd: source, stdio: "pipe",
            });
        }

        // Point the gitfile at a modules/ path under the workspace's own `.git` FILE. That is
        // what a removed submodule gitdir leaves behind, and reaching through a file yields
        // ENOTDIR rather than ENOENT — the second shape, and the one `gitLinkKind` turns into
        // a throw instead of a classification.
        const missingModuleGitDir = join(workspace, ".git", "modules", "webapp");
        expect(existsSync(missingModuleGitDir)).toBe(false);
        overwriteGitFixtureFile(join(workspace, "webapp", ".git"), `gitdir: ${missingModuleGitDir}\n`);
        // The source must stop claiming the path too. While it still registers a worktree
        // here, ccc refuses the workspace as damaged — correctly, and that is a different
        // case from the one under test.
        const registrations = join(repoPath, "webapp", ".git", "worktrees");
        rmSync(join(registrations, readdirSync(registrations)[0]), { recursive: true, force: true });

        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        let detected: unknown;
        try {
            detected = detectWorktreeWorkspaceBranch(workspace);
        } finally {
            process.stderr.write = originalWrite;
        }

        expect(detected, "a deleted submodule gitdir must not take the workspace down").toBeTruthy();
        const notice = stderr.join("");
        expect(notice).toContain("Skipping nested Git repository");
        expect(notice).toContain(JSON.stringify(join(workspace, "webapp")));
        expect(notice).not.toContain("not owned by its parent");
    });

    // Third variant reported from the same machine, and the one whose message hid the cause
    // deepest: `Unable to inspect nested Git repository` wrapping `Unable to inspect worktree
    // common directory` wrapping `worktree registration does not point back to workspace`.
    // The administrative directory is present; it and the checkout simply disagree.
    it("skips a nested worktree whose registration no longer points back to it", () => {
        const workspace = getWorkspacePath(repoPath, "feature-backlink");
        spawnSync("git", ["branch", "feature-backlink"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-backlink"], { cwd: repoPath, stdio: "pipe" });

        const sources: Record<string, string> = {};
        for (const name of ["api", "webapp"]) {
            const source = join(repoPath, name);
            sources[name] = source;
            mkdirSync(source, { recursive: true });
            for (const args of [
                ["init"],
                ["config", "user.email", "t@example.com"],
                ["config", "user.name", "t"],
                ["commit", "--allow-empty", "-m", "init"],
            ]) spawnSync("git", args, { cwd: source, stdio: "pipe" });
            spawnSync("git", ["worktree", "add", join(workspace, name), "-b", "feature-backlink"], {
                cwd: source, stdio: "pipe",
            });
        }

        // Point the registration at some other checkout. The admin directory still exists, so
        // none of the earlier reachability checks fire; only the back-link comparison does.
        const registrations = join(sources.api, ".git", "worktrees");
        const registration = join(registrations, readdirSync(registrations)[0], "gitdir");
        writeFileSync(registration, `${join(workspace, "webapp", ".git")}\n`);

        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        let detected: unknown;
        try {
            detected = detectWorktreeWorkspaceBranch(workspace);
        } finally {
            process.stderr.write = originalWrite;
        }

        expect(detected, "a stale registration must not take the workspace down").toBeTruthy();
        const notice = stderr.join("");
        expect(notice).toContain("Skipping nested Git repository");
        expect(notice).toContain(JSON.stringify(join(workspace, "api")));
        expect(notice, "the cause must be named, not buried under \"Unable to inspect\"")
            .toContain("no longer points back");
        expect(notice, "and the remedy must be named").toContain("git worktree repair");
        expect(notice).not.toContain("not owned by its parent");
    });

    // A refusal with no way out is the same defect as a refusal that names the wrong cause.
    // This pins both halves: that the error identifies the checkout, and that the command it
    // prescribes actually repairs it — asserted by running that command and reopening.
    it("names the damaged checkout and prescribes a repair that works", () => {
        const workspace = getWorkspacePath(repoPath, "feature-damaged");
        spawnSync("git", ["branch", "feature-damaged"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-damaged"], { cwd: repoPath, stdio: "pipe" });

        const source = join(repoPath, "webapp");
        mkdirSync(source, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: source, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", join(workspace, "webapp"), "-b", "feature-damaged"], {
            cwd: source, stdio: "pipe",
        });

        // Registration intact, gitfile broken — the state `git worktree prune` cannot clear.
        overwriteGitFixtureFile(join(workspace, "webapp", ".git"), "gitdir: /nonexistent/modules/webapp\n");

        let message = "";
        let thrown: unknown;
        try {
            detectWorktreeWorkspaceBranch(workspace);
        } catch (error) {
            thrown = error;
            message = (error as Error).message;
        }
        expect(message).toContain("Workspace Git metadata is missing or damaged.");
        expect(message, "the operator must learn which checkout to repair")
            .toContain(JSON.stringify(join(workspace, "webapp")));
        // ccc offers to run it; it does not hand the operator a command to retype.
        expect(message).toContain("ccc can run that for you");
        expect(thrown, "the caller needs a repair plan, not prose").toBeInstanceOf(
            DamagedWorkspaceMetadataError,
        );
        expect((thrown as DamagedWorkspaceMetadataError).repairs).toEqual([{
            checkoutPath: join(workspace, "webapp"),
            sourcePath: source,
        }]);

        // Prune is deliberately not prescribed, because it does nothing here.
        const pruned = spawnSync("git", ["worktree", "prune", "-v"], {
            cwd: source, encoding: "utf-8", stdio: "pipe",
        });
        expect((pruned.stdout || "").trim(), "prune must be a no-op in this state").toBe("");

        // The repair ccc would run on approval, driven through the exported entry point.
        const repaired = repairWorkspaceWorktree(
            (thrown as DamagedWorkspaceMetadataError).repairs[0],
        );
        expect(repaired.ok, `repair failed: ${repaired.detail}`).toBe(true);

        expect(
            detectWorktreeWorkspaceBranch(workspace),
            "and the workspace must open afterwards",
        ).toBe("feature-damaged");
    });

    // Everything in that NOTE is repository-controlled. `git ls-files -z` is unquoted by design,
    // so a submodule name carries whatever bytes its author chose straight to the terminal of
    // whoever opens the workspace — including the ESC sequences that rewrite what they see and
    // the bidi override that reverses the path they are about to act on.
    it("escapes repository-controlled control characters before printing them", () => {
        const escape = String.fromCharCode(0x1b);
        const bell = String.fromCharCode(0x07);
        const rightToLeftOverride = String.fromCharCode(0x202e);
        // Zl and Zp. Not control characters, not format characters, and line terminators all
        // the same — the pair that a list of remembered characters keeps leaving out.
        const lineSeparator = String.fromCharCode(0x2028);
        const paragraphSeparator = String.fromCharCode(0x2029);

        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-control-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        const hostile = `svc${escape}[31m-${rightToLeftOverride}api${bell}`;
        const nativeName = process.platform === "win32" ? "native-api" : hostile;
        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", join(workspace, "services", nativeName), "-b", "nested-branch"], {
            cwd: nestedSource, stdio: "pipe",
        });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/${nativeName}`,
        ], { cwd: workspace, stdio: "pipe" });

        const managementRoot = join(nestedSource, ".git", "worktrees");
        const management = join(managementRoot, readdirSync(managementRoot)[0], "gitdir");
        expect(existsSync(management), "the nested worktree must really be registered").toBe(true);
        writeFileSync(
            management,
            `/nosuchroot-zzz/ws/services/${hostile}/${escape}[5mBLINK${lineSeparator}x${paragraphSeparator}y/.git\n`,
        );

        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: any) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        try {
            detectWorktreeWorkspaceBranch(workspace);
        } finally {
            process.stderr.write = originalWrite;
            rmSync(nestedSource, { recursive: true, force: true });
        }

        const notice = stderr.join("");
        expect(notice, "the NOTE must actually have been printed").toContain("Skipping nested Git repository");
        expect(notice, "an escape sequence must not reach the terminal").not.toContain(escape);
        expect(notice, "a bidi override must not reach the terminal").not.toContain(rightToLeftOverride);
        expect(notice, "a bell must not reach the terminal").not.toContain(bell);
        expect(notice, "U+2028 is a line terminator too").not.toContain(lineSeparator);
        expect(notice, "and so is U+2029").not.toContain(paragraphSeparator);
        // Escaped, not deleted — the operator still has to be able to identify the directory.
        expect(notice).toContain("\\u001b");
        expect(notice).toContain("\\u202e");
        expect(notice).toContain("\\u2028");
        expect(notice).toContain("\\u2029");
        // One line per NOTE line. A separator that survived would split it into what looks
        // like two. The count is the NOTE's own shape, so it moves when the NOTE is reworded
        // — five since the container sentence stopped claiming to be the only cause.
        // Seven since the container sentence stopped claiming to be the only cause, the
        // "ordinary files" promise started saying what -f does to them, and that promise
        // started admitting that the repair prompt printed below it can make -f moot.
        expect(notice.split("\n").filter((line) => line.trim()).length).toBe(8);
    });

    // Escaping control characters is not on its own enough. The name is rendered into a line
    // with delimiters and its own escape syntax, so a name can lie about where it ends, or
    // about whether the escapes in it are ones this code put there.
    it("does not let a repository name forge a field or an escape sequence in the NOTE", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-forge-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", join(workspace, "services", "nested-api"), "-b", "nested-branch"], {
            cwd: nestedSource, stdio: "pipe",
        });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        // The recorded path is the least validated input on this boundary: it is the content of
        // a file, subject to none of the checks a tracked path goes through. This one closes the
        // field and opens a plausible replacement, and claims an escape it never had.
        const managementRoot = join(nestedSource, ".git", "worktrees");
        writeFileSync(
            join(managementRoot, readdirSync(managementRoot)[0], "gitdir"),
            '/nosuchroot-zzz/a": names "/innocent/path\\u001b/.git\n',
        );

        const stderr: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: any) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
        try {
            detectWorktreeWorkspaceBranch(workspace);
        } finally {
            process.stderr.write = originalWrite;
            rmSync(nestedSource, { recursive: true, force: true });
        }

        const notice = stderr.join("");
        expect(notice, "the NOTE must actually have been printed").toContain("Skipping nested Git repository");
        // The quote that would have ended the field is escaped, so the forged `names "..."`
        // cannot be read as this line's own second field.
        expect(notice).toContain('\\"');
        expect(notice, "a name must not be able to open an unescaped field of its own")
            .not.toContain('names "/innocent/path');
        // A backslash the NAME contained is doubled, so it cannot pass for an escape this
        // code emitted. A real one, escaped by us, stays single.
        expect(notice, "a literal backslash-u in a name must not read as an escape we wrote")
            .toContain("\\\\u001b");
    });

    // Driven directly, because the production route always wraps: the marker is attached two
    // frames below, so the raw form is reachable only through a TOCTOU window I could not make
    // deterministic. That is iteration 1 of the same loop, not a separate branch, and pinning it
    // here is honest where building a race fixture would not be.
    describe("unreachableRecordedGitPath", () => {
        const marked = (extra: Record<string, unknown>) => Object.assign(new Error("x"), extra);

        it("answers on the error itself, not only on what it wraps", () => {
            expect(unreachableRecordedGitPath(marked({ recordedGitPath: "/a/.git", code: "ENOENT" })))
                .toBe("/a/.git");
        });

        it("finds a marker and an errno that sit on different links of the chain", () => {
            const cause = marked({ code: "ENOENT" });
            const middle = new Error("wrapped", { cause });
            (middle as unknown as Record<string, unknown>).recordedGitPath = "/b/.git";
            expect(unreachableRecordedGitPath(new Error("outer", { cause: middle }))).toBe("/b/.git");
        });

        it.each(["/recorded/competing\nworktree/.git", "/recorded/competing-worktree\n/.git", "/recorded/competing-worktree /.git"])("preserves the exact hostile recorded path %j", (recordedGitPath) => {
            expect(unreachableRecordedGitPath(marked({ recordedGitPath, code: "ENOENT" })))
                .toBe(recordedGitPath);
        });

        it("accepts ENOTDIR as well as ENOENT", () => {
            expect(unreachableRecordedGitPath(marked({ recordedGitPath: "/c/.git", code: "ENOTDIR" })))
                .toBe("/c/.git");
        });

        it("refuses a recorded path whose resolution failed for some other reason", () => {
            expect(unreachableRecordedGitPath(marked({ recordedGitPath: "/d/.git", code: "ELOOP" })))
                .toBeNull();
        });

        it("refuses an errno that carries no recorded path", () => {
            expect(unreachableRecordedGitPath(marked({ code: "ENOENT" }))).toBeNull();
        });

        it("terminates on a chain that points at itself", () => {
            const looping = marked({ code: "ENOENT" }) as Error & { cause?: unknown };
            looping.cause = looping;
            expect(unreachableRecordedGitPath(looping)).toBeNull();
        });
    });

    // Refusing to CREATE a half checkout is right and is pinned elsewhere. Refusing to OPEN a
    // workspace that already exists is not: it removes the only tool that could repair it. The
    // reporting operator hit this three times in one session and every recovery was a manual
    // move, because `ccc` would not start at all.
    it("opens an existing workspace whose tracked submodule is not initialized", () => {
        const origin = join(tmpdir(), `wt-uninit-origin-${randomUUID()}`);
        mkdirSync(origin, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: origin, stdio: "pipe" });

        // Named with an escape sequence: this path reaches the NOTE from `git ls-files -z`,
        // which is unquoted by design, so it is the third repository-controlled string printed
        // to an operator's terminal and the only one that was not covered.
        const submodulePath = "services/api";
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, submodulePath,
        ], { cwd: repoPath, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add api submodule"], { cwd: repoPath, stdio: "pipe" });

        const previous = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
        try {
            const workspace = getWorkspacePath(repoPath, "feature-login");
            spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
            spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

            // The state: tracked in the index, nothing at the path. Reached by a clone without
            // --recursive, by an interrupted submodule update, or by a repair that moved the
            // directory away and failed to put it back.
            const uninitialized = join(workspace, "services", "api");
            rmSync(uninitialized, { recursive: true, force: true });
            mkdirSync(uninitialized, { recursive: true });
            // Detection runs twice below, so the NOTE's own once-per-path guard is exercised;
            // AC-002 asks for it and only the sibling NOTE had it pinned.
            const stranded = join(uninitialized, "STRANDED.txt");
            writeFileSync(stranded, "files sitting at an uninitialized submodule's path");

            const stderr: string[] = [];
            const originalWrite = process.stderr.write;
            process.stderr.write = ((chunk: any) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
            let branch;
            try {
                branch = detectWorktreeWorkspaceBranch(workspace);
                detectWorktreeWorkspaceBranch(workspace);
            } finally {
                process.stderr.write = originalWrite;
            }

            expect(branch, "an uninitialized submodule must not make the workspace unopenable")
                .toBe("feature-login");

            // Through the call the CLI actually makes next. Stopping at
            // detectWorktreeWorkspaceBranch hid the fact that `ccc` then died in
            // getWorktreeGitMounts with a message naming neither the submodule nor a remedy —
            // strictly worse than the abort this change removed, because at least that one said
            // what was wrong. `required` is true exactly when detection succeeded.
            // A checkout's .git file cannot overlay the original repository's .git directory.
            // No path of Windows is one of the container.
            if (process.platform === "win32") expect(() => getWorktreeGitMounts(workspace, true, repoPath)).not.toThrow();
            else expect(() => getWorktreeGitMounts(workspace, true, repoPath))
                .toThrow(/Conflicting Git mount sources/);
            expect(() => getWorktreeGitMounts(workspace, true, "/project/checkout"))
                .not.toThrow();
            // And the call after THAT. Stopping at getWorktreeGitMounts hid that
            // assertWorkspaceBranch still refused with "not owned by its source repository" —
            // the same shape as before, one message further along. The options are the ones
            // src/index.ts passes on the arm that opens an existing workspace.
            expect(() => assertWorkspaceBranch(
                workspace, "feature-login", spawnSync, repoPath, { allowTrackedGitlinks: true },
            )).not.toThrow();
            const notice = stderr.join("");
            expect(notice, "and the operator has to be told what was left out")
                .toContain("Tracked submodule");
            expect(notice).toContain("is not initialized");
            expect(notice).toContain("services");
            // The remedy. `git submodule update --init` was measured to leave a workspace ccc
            // cannot open at all, so it must not come back, and `ccc @<branch>` is the only
            // invocation that repairs.
            expect(notice, "the remedy must be the one that works").toContain("ccc @<branch>");
            expect(notice, "and must not be the one measured to make things worse")
                .not.toContain("submodule update --init");
            expect(notice.split("Tracked submodule").length - 1, "once, not once per scan").toBe(1);
            // The path is quoted, as the other two operator strings are. It cannot be driven
            // with a control character from here: a submodule named with one is refused earlier
            // as "not owned by its parent", because `git ls-files --stage` C-quotes the name and
            // `isTrackedGitlink` compares it raw — the queued defect. So the escaping is
            // defence in depth today and load-bearing the moment that defect is fixed, which is
            // why it stays and why no fixture in this file can currently exercise it.
            expect(notice).toContain('"');

            // Unmanaged means not deleted SILENTLY. Without -f the operator is warned and
            // nothing is lost; the warning names what is there and how to go through.
            const removal = removeWorkspace(repoPath, "feature-login");
            expect(removal.removed).toEqual([]);
            expect(existsSync(stranded), "content at the unmanaged path must survive the warning").toBe(true);
            expect(removal.errors.join(" "), "the remedy has to match what is actually there")
                .toContain("move them out of the workspace");
            // And what is there is files, not a repository. `stranded` is a file at a tracked
            // submodule's path with no `.git` beside it; the message used to call that "a
            // nested Git repository ccc does not manage", which is the kind of inaccuracy an
            // operator acts on and then cannot find the repository it named.
            expect(removal.errors.join(" "), "named for what it is").toContain("files where");
            expect(removal.errors.join(" "), "and name the way through").toContain("re-run with -f");

            // Empty: nothing to protect but the directory is there. Still warned, and the
            // message says to remove the directory rather than "move your files out" of one
            // with none.
            rmSync(stranded);
            const emptyRemoval = removeWorkspace(repoPath, "feature-login");
            expect(emptyRemoval.removed).toEqual([]);
            const emptyMessage = emptyRemoval.errors.join(" ");
            expect(emptyMessage).toContain("empty directory");
            expect(emptyMessage).toContain("remove the directory");
            // And it must not claim a repository is there or that ccc failed to inspect it:
            // the read succeeded and returned nothing, which is how this state is recognised.
            expect(emptyMessage, "no diagnosis without its evidence")
                .not.toContain("could not inspect");

            // Absent: nothing there at all. Refusing would hand the operator a remedy they
            // cannot perform, so removal proceeds.
            rmSync(uninitialized, { recursive: true, force: true });
            const absentRemoval = removeWorkspace(repoPath, "feature-login", { force: true });
            expect(absentRemoval.errors, "an absent path is not something to protect").toEqual([]);
            expect(absentRemoval.removed.length).toBeGreaterThan(0);
        } finally {
            if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
            else process.env.GIT_ALLOW_PROTOCOL = previous;
            rmSync(origin, { recursive: true, force: true });
        }
    });

    // This dedicated row needs real POSIX permission denial; ordinary states above stay active.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("protects an unreadable uninitialized submodule before removing any root content", () => {
        const origin = mkdtempSync(join(tmpdir(), "wt-permission-origin-"));
        try {
            initRepo(origin);
            const git = (...args: string[]): void => {
                const result = spawnSync("git", args, { cwd: repoPath, encoding: "utf-8", stdio: "pipe" });
                expect(result.error).toBeUndefined();
                expect(result.status, result.stderr).toBe(0);
            };
            git("-c", "protocol.file.allow=always", "submodule", "add", origin, "services/api");
            git("commit", "-am", "add permission submodule");
            const branch = "uninitialized-unreadable";
            const workspace = getWorkspacePath(repoPath, branch);
            branchWorkspaces.push(workspace);
            git("worktree", "add", "-b", branch, workspace);
            const uninitialized = join(workspace, "services", "api");
            mkdirSync(uninitialized, { recursive: true });
            const stranded = join(uninitialized, "STRANDED.txt");
            writeFileSync(stranded, "back again");
            // Uncommitted work in the workspace ROOT. It is what -f destroyed on its way to
            // failing on the unreadable directory, and nothing was watching it.
            const operatorWork = join(workspace, "MY-OWN-WORK.txt");
            writeFileSync(operatorWork, "not committed anywhere");
            chmodSync(uninitialized, 0o111);
            try {
                const unreadable = removeWorkspace(repoPath, branch);
                expect(unreadable.removed, "an unreadable directory is not an empty one").toEqual([]);
                // And the message says why, rather than telling them to move files they cannot see.
                expect(unreadable.errors.join(" ")).toContain("could not read");
                expect(unreadable.errors.join(" "), "not the remedy for a directory it could read")
                    .not.toContain("move it out of the workspace");

                // -f must NOT go through here, and the reason is arithmetic rather than
                // policy: a directory with no read bit cannot be enumerated, so `rm -rf`
                // cannot empty it. Letting -f start anyway does not delete the workspace —
                // it deletes as far as this directory and stops, and what it gets through
                // FIRST is the workspace root. Measured on this fixture at the commit that
                // did let it through: `.git` gone, tracked files gone, the operator's
                // untracked file gone, and ccc then refused to touch the remains at all.
                const forcedUnreadable = removeWorkspace(repoPath, branch, { force: true });
                const forcedSaid = forcedUnreadable.errors.join(" ");
                expect(forcedSaid, "it says ccc cannot read it, not that ownership changed")
                    .toContain("cannot delete a directory it cannot read");
                expect(forcedSaid, "and the remedy is the one that works").toContain("make it readable");
                // The assertions that matter, and the ones both versions of this step were
                // missing: what is still on disk. The step used to assert only which phrases
                // were or were not in `errors`, which stayed green while the workspace was
                // being emptied.
                expect(existsSync(join(workspace, ".git")), "the workspace is not entered at all")
                    .toBe(true);
                expect(existsSync(operatorWork), "and uncommitted work in the root survives")
                    .toBe(true);
            } finally {
                // The step above may have moved the directory this was restoring.
                if (existsSync(uninitialized)) chmodSync(uninitialized, 0o755);
            }
        } finally {
            rmSync(origin, { recursive: true, force: true });
        }
    });

    // Two different NOTEs can apply to the same path in one process. Sharing a dedup key by path
    // alone meant whichever fired first silenced the other forever, and the one that loses is the
    // more useful: the container-boundary explanation is the most actionable line ccc prints.
    it("does not let one NOTE about a path suppress a different NOTE about the same path", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-twonote-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        mkdirSync(join(workspace, "services"), { recursive: true });
        const nested = join(workspace, "services", "nested-api");
        spawnSync("git", ["worktree", "add", nested, "-b", "nested-branch"], { cwd: nestedSource, stdio: "pipe" });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        const capture = (): string => {
            const out: string[] = [];
            const original = process.stderr.write;
            process.stderr.write = ((chunk: any) => { out.push(String(chunk)); return true; }) as typeof process.stderr.write;
            try { detectWorktreeWorkspaceBranch(workspace); } catch { /* the second state may abort */ }
            finally { process.stderr.write = original; }
            return out.join("");
        };

        // First state: the gitlink is gone, so the path is an uninitialized submodule.
        const gitFile = join(nested, ".git");
        const savedGitFile = readFileSync(gitFile, "utf-8");
        rmSync(gitFile);
        expect(capture(), "the uninitialized NOTE must fire first").toContain("is not initialized");

        // Second state, same path: the gitlink is back and names a path this machine cannot
        // resolve. A different diagnosis, and it must not be swallowed by the first one's key.
        writeFileSync(gitFile, savedGitFile);
        const managementRoot = join(nestedSource, ".git", "worktrees");
        writeFileSync(
            join(managementRoot, readdirSync(managementRoot)[0], "gitdir"),
            "/nosuchroot-zzz/ws/services/nested-api/.git\n",
        );
        const second = capture();
        rmSync(nestedSource, { recursive: true, force: true });

        expect(second, "the second, more actionable diagnosis must still be printed")
            .toContain("its Git metadata");
        expect(second).toContain("/nosuchroot-zzz/ws/services/nested-api/.git");
    });

    // The source side is create-time protection and stays strict. Nothing pinned it: a mutation
    // relaxing it the same way passed the whole suite, while the guide told a future editor that
    // scan protected nothing. Both were wrong, and neither would have objected.
    it("still aborts when the SOURCE side of a tracked submodule is not initialized", () => {
        const origin = join(tmpdir(), `wt-srcdeinit-origin-${randomUUID()}`);
        mkdirSync(origin, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: origin, stdio: "pipe" });

        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: repoPath, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add api submodule"], { cwd: repoPath, stdio: "pipe" });

        const previous = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
        try {
            const workspace = getWorkspacePath(repoPath, "feature-login");
            spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
            spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

            const deinit = spawnSync("git", ["submodule", "deinit", "--force", "--", "services/api"], {
                cwd: repoPath, encoding: "utf-8", stdio: "pipe",
            });
            expect(deinit.status, deinit.stderr).toBe(0);
            expect(existsSync(join(repoPath, "services", "api", ".git"))).toBe(false);

            expect(() => assertWorkspaceBranch(workspace, "feature-login", spawnSync, repoPath))
                .toThrow("Tracked submodule repository is not initialized");
        } finally {
            if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
            else process.env.GIT_ALLOW_PROTOCOL = previous;
            rmSync(origin, { recursive: true, force: true });
        }
    });

    // The skip must not swallow a judgement that simply happened to raise an errno on its way.
    // `gitLinkKind` inspects ownership with bare filesystem calls, so a candidate can make one
    // of them fail at the exact point a judgement was about to be made — and an errno cannot be
    // told apart from the portability case it was widened for.
    it("still aborts when an ownership check fails before it can be decided", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-own-source-${randomUUID()}`);
        const unrelated = join(tmpdir(), `wt-own-unrelated-${randomUUID()}`);
        for (const repository of [nestedSource, unrelated]) {
            mkdirSync(repository, { recursive: true });
            for (const args of [
                ["init"],
                ["config", "user.email", "t@example.com"],
                ["config", "user.name", "t"],
                ["commit", "--allow-empty", "-m", "init"],
            ]) spawnSync("git", args, { cwd: repository, stdio: "pipe" });
        }

        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", join(workspace, "services", "nested-api"), "-b", "nested-branch"], {
            cwd: nestedSource, stdio: "pipe",
        });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        // Points the management entry at a repository that has no `worktrees` directory, so the
        // lstat of that directory raises ENOENT exactly where "management entry is outside its
        // source repository" was about to be decided.
        const managementRoot = join(nestedSource, ".git", "worktrees");
        writeFileSync(
            join(managementRoot, readdirSync(managementRoot)[0], "commondir"),
            `${join(unrelated, ".git")}\n`,
        );

        try {
            expect(() => detectWorktreeWorkspaceBranch(workspace))
                .toThrow("Unable to inspect nested Git repository");
        } finally {
            rmSync(nestedSource, { recursive: true, force: true });
            rmSync(unrelated, { recursive: true, force: true });
        }
    });

    // The narrowness of UNREACHABLE_PATH_CODES is the load-bearing part of the skip: a candidate
    // that cannot be read for any OTHER reason must still refuse the workspace rather than be
    // quietly dropped from the set the ownership guards police. ELOOP is used because it does not
    // depend on the uid the suite runs as, which in this container is root.
    it("still refuses a nested repository whose metadata cannot be read for another reason", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedSource = join(tmpdir(), `wt-loop-source-${randomUUID()}`);
        mkdirSync(nestedSource, { recursive: true });
        for (const args of [
            ["init"],
            ["config", "user.email", "t@example.com"],
            ["config", "user.name", "t"],
            ["commit", "--allow-empty", "-m", "init"],
        ]) spawnSync("git", args, { cwd: nestedSource, stdio: "pipe" });

        const nestedPath = join(workspace, "services", "nested-api");
        mkdirSync(join(workspace, "services"), { recursive: true });
        spawnSync("git", ["worktree", "add", nestedPath, "-b", "nested-branch"], { cwd: nestedSource, stdio: "pipe" });
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/nested-api`,
        ], { cwd: workspace, stdio: "pipe" });

        const loopRoot = join(tmpdir(), `wt-loop-${randomUUID()}`);
        mkdirSync(loopRoot, { recursive: true });
        directorySymlink(join(loopRoot, "b"), join(loopRoot, "a"));
        directorySymlink(join(loopRoot, "a"), join(loopRoot, "b"));

        const management = join(nestedSource, ".git", "worktrees", "nested-api", "gitdir");
        expect(existsSync(management), "the nested worktree must really be registered").toBe(true);
        writeFileSync(management, `${join(loopRoot, "a")}/.git\n`);

        try {
            expect(() => detectWorktreeWorkspaceBranch(workspace))
                .toThrow("Unable to inspect nested Git repository");
        } finally {
            rmSync(loopRoot, { recursive: true, force: true });
            rmSync(nestedSource, { recursive: true, force: true });
        }
    });

    // The other side of the line this change moves. These are judgements, not I/O failures, and
    // softening one of them would turn a repository ccc refuses to touch into one it quietly
    // ignores — a worse outcome than the bug being fixed.
    it("still refuses a nested repository whose metadata is a symbolic link", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], { cwd: repoPath, stdio: "pipe" });

        const nestedPath = join(workspace, "services", "linked-api");
        mkdirSync(nestedPath, { recursive: true });
        const decoy = join(tmpdir(), `wt-decoy-git-${randomUUID()}`);
        mkdirSync(decoy, { recursive: true });
        directorySymlink(decoy, join(nestedPath, ".git"));
        spawnSync("git", [
            "update-index", "--add", "--cacheinfo",
            `160000,${"0".repeat(39)}1,services/linked-api`,
        ], { cwd: workspace, stdio: "pipe" });

        expect(() => detectWorktreeWorkspaceBranch(workspace)).toThrow(/symbolic link/);
    });

    it("detects a unified workspace only when .git is a worktree file", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });

        expect(detectWorktreeWorkspaceBranch(workspace)).toBe("feature-login");
        expect(() => assertWorkspaceBranch(workspace, "feature-login")).not.toThrow();
    });

    it("ignores inherited Git selectors when detecting a colliding workspace branch", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const previous = {
            GIT_DIR: process.env.GIT_DIR,
            GIT_WORK_TREE: process.env.GIT_WORK_TREE,
            GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
            GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
        };
        process.env.GIT_DIR = join(repoPath, ".git");
        process.env.GIT_WORK_TREE = repoPath;
        process.env.GIT_COMMON_DIR = join(repoPath, ".git");
        process.env.GIT_INDEX_FILE = join(repoPath, ".git", "index");
        try {
            expect(detectWorktreeWorkspaceBranch(workspace)).toBe("feature-login");
            expect(() => assertWorkspaceBranch(workspace, "feature/login"))
                .toThrow("belongs to branch 'feature-login'");
        } finally {
            for (const [name, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        }
    });

    it("validates every child repository in a multi-repo workspace", () => {
        const source = join(repoPath, "source");
        mkdirSync(source);
        initRepo(join(source, "frontend"));
        initRepo(join(source, "backend"));
        const result = createWorkspace(source, "feature");

        expect(() => assertWorkspaceBranch(result.workspacePath, "feature")).not.toThrow();
        expect(detectWorktreeWorkspaceBranch(result.workspacePath)).toBe("feature");

        spawnSync("git", ["switch", "-c", "wrong-branch"], {
            cwd: join(result.workspacePath, "backend"),
            stdio: "pipe",
        });
        expect(() => assertWorkspaceBranch(result.workspacePath, "feature"))
            .toThrow("repository 'backend' belongs to branch 'wrong-branch'");
        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("do not share one checked-out branch");
    });

    it("rejects a same-branch directory that is not owned by the source repositories", () => {
        const source = join(repoPath, "owned-source");
        const sourceRepo = join(source, "frontend");
        mkdirSync(source);
        initRepo(sourceRepo);
        spawnSync("git", ["branch", "feature"], { cwd: sourceRepo, stdio: "pipe" });

        const workspace = getWorkspacePath(source, "feature");
        const foreignRepo = join(workspace, "frontend");
        mkdirSync(workspace);
        initRepo(foreignRepo);
        spawnSync("git", ["switch", "-c", "feature"], { cwd: foreignRepo, stdio: "pipe" });

        expect(() => assertWorkspaceBranch(workspace, "feature", spawnSync, source))
            .toThrow("is not owned by its source repository");
    });

    it("validates independently managed nested worktrees in a unified workspace", () => {
        const nestedSource = join(repoPath, "nested");
        initRepo(nestedSource);
        const result = createWorkspace(repoPath, "nested-feature");
        const nestedWorkspace = join(result.workspacePath, "nested");

        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-feature",
            spawnSync,
            repoPath,
        )).not.toThrow();

        spawnSync("git", ["switch", "-c", "wrong-nested"], {
            cwd: nestedWorkspace,
            stdio: "pipe",
        });
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-feature",
            spawnSync,
            repoPath,
        )).toThrow("repository 'nested' belongs to branch 'wrong-nested'");
        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("do not share one checked-out branch");
    });

    it("rejects a same-branch nested worktree owned by another repository", () => {
        const nestedSource = join(repoPath, "nested-owned");
        const foreignSource = join(repoPath, "foreign-source");
        initRepo(nestedSource);
        initRepo(foreignSource);
        const result = createWorkspace(repoPath, "nested-owner-check");
        const nestedWorkspace = join(result.workspacePath, "nested-owned");
        const foreignWorkspace = join(
            result.workspacePath,
            "foreign-source",
        );
        spawnSync("git", ["worktree", "remove", "--force", nestedWorkspace], {
            cwd: nestedSource,
            stdio: "pipe",
        });
        spawnSync("git", ["worktree", "remove", "--force", foreignWorkspace], {
            cwd: foreignSource,
            stdio: "pipe",
        });
        const replacement = spawnSync(
            "git",
            [
                "worktree",
                "add",
                nestedWorkspace,
                "nested-owner-check",
            ],
            { cwd: foreignSource, encoding: "utf-8", stdio: "pipe" },
        );
        expect(replacement.status, replacement.stderr).toBe(0);

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("is not owned by its source repository");
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-owner-check",
            spawnSync,
            repoPath,
        )).toThrow("is not owned by its source repository");
    });

    it("rejects a managed nested worktree replaced by an independent repository", () => {
        const nestedSource = join(repoPath, "nested-regular-replacement");
        initRepo(nestedSource);
        const result = createWorkspace(repoPath, "nested-regular-check");
        const nestedWorkspace = join(result.workspacePath, "nested-regular-replacement");
        spawnSync("git", ["worktree", "remove", "--force", nestedWorkspace], {
            cwd: nestedSource,
            stdio: "pipe",
        });
        initRepo(nestedWorkspace);

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("contains unmanaged Git repository 'nested-regular-replacement'");
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-regular-check",
            spawnSync,
            repoPath,
        )).toThrow("is not owned by its source repository");
    });

    it("rejects a unified workspace when registered nested metadata disappears", () => {
        const nestedSource = join(repoPath, "nested");
        initRepo(nestedSource);
        const result = createWorkspace(repoPath, "nested-missing");
        rmSync(join(result.workspacePath, "nested", ".git"));

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("Workspace Git metadata is missing or damaged");
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-missing",
            spawnSync,
            repoPath,
        )).toThrow("is not owned by its source repository");
    });

    it("ignores an unmanaged nested repository during direct worktree detection", () => {
        const result = createWorkspace(repoPath, "nested-foreign");
        const foreign = join(result.workspacePath, "foreign");
        initRepo(foreign);

        expect(detectWorktreeWorkspaceBranch(result.workspacePath)).toBe("nested-foreign");
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-foreign",
            spawnSync,
            repoPath,
        )).not.toThrow();
    });

    it("rejects a nested repository injected into a root-tracked directory", () => {
        const tracked = join(repoPath, "tracked");
        mkdirSync(tracked);
        writeFileSync(join(tracked, "owned.txt"), "owned");
        spawnSync("git", ["add", "tracked/owned.txt"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "track directory"], { cwd: repoPath, stdio: "pipe" });
        const result = createWorkspace(repoPath, "nested-shadow");
        initRepo(join(result.workspacePath, "tracked"));

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("contains unmanaged Git repository 'tracked'");
        expect(() => assertWorkspaceBranch(
            result.workspacePath,
            "nested-shadow",
            spawnSync,
            repoPath,
        )).toThrow("contains unowned Git repository 'tracked'");
    });

    it("rejects worktree metadata whose registration does not point back to the workspace", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const gitDir = readFileSync(join(workspace, ".git"), "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        writeFileSync(join(gitDir, "gitdir"), join(repoPath, ".git"));

        expect(() => detectWorktreeWorkspaceBranch(workspace))
            .toThrow("Unable to inspect worktree common directory");
    });

    it("rejects worktree metadata with a missing registration back-pointer", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const gitDir = readFileSync(join(workspace, ".git"), "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        rmSync(join(gitDir, "gitdir"));

        expect(() => detectWorktreeWorkspaceBranch(workspace))
            .toThrow("Unable to inspect worktree common directory");
    });

    it.skipIf(process.platform === "win32")("fails closed when root .git metadata is a symlink loop", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const rootGit = join(workspace, ".git");
        rmSync(rootGit);
        symlinkSync(".git", rootGit);

        expect(() => detectWorktreeWorkspaceBranch(workspace))
            .toThrow("Invalid worktree metadata");
    });

    it("fails closed when a registered root worktree loses its .git metadata", () => {
        const workspace = getWorkspacePath(repoPath, "feature-login");
        spawnSync("git", ["branch", "feature-login"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["worktree", "add", workspace, "feature-login"], {
            cwd: repoPath,
            stdio: "pipe",
        });
        rmSync(join(workspace, ".git"));

        expect(() => detectWorktreeWorkspaceBranch(workspace))
            .toThrow("Workspace Git metadata is missing or damaged");
    });

    it("rejects a regular root repository mixed with child worktrees", () => {
        const source = join(repoPath, "mixed-source");
        mkdirSync(source);
        initRepo(join(source, "frontend"));
        const result = createWorkspace(source, "feature");
        spawnSync("git", ["init"], { cwd: result.workspacePath, stdio: "pipe" });

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("mixture of a root repository and child worktrees");
    });

    it("rejects a regular root repository when registered child metadata is missing", () => {
        const source = join(repoPath, "damaged-mixed-source");
        mkdirSync(source);
        initRepo(join(source, "frontend"));
        const result = createWorkspace(source, "feature");
        rmSync(join(result.workspacePath, "frontend", ".git"));
        spawnSync("git", ["init"], { cwd: result.workspacePath, stdio: "pipe" });

        expect(() => detectWorktreeWorkspaceBranch(result.workspacePath))
            .toThrow("mixture of a root repository and child worktrees");
    });
});

describe("removeWorkspace", () => {
    let tmpDir: string;
    let sourceDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        sourceDir = join(tmpDir, "projects");
        mkdirSync(sourceDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("validates branch name", () => {
        expect(() => removeWorkspace(sourceDir, "--evil")).toThrow(
            /cannot start with '-'/,
        );
    });

    it("throws when workspace not found", () => {
        expect(() => removeWorkspace(sourceDir, "nonexistent")).toThrow(
            /Workspace not found/,
        );
    });

    it("preserves a foreign same-branch sibling directory even with force", () => {
        initRepo(sourceDir);
        spawnSync("git", ["branch", "feature"], { cwd: sourceDir, stdio: "pipe" });
        const workspace = getWorkspacePath(sourceDir, "feature");
        initRepo(workspace);
        spawnSync("git", ["switch", "-c", "feature"], { cwd: workspace, stdio: "pipe" });

        expect(() => removeWorkspace(sourceDir, "feature", { force: true }))
            .toThrow("is not owned by source repository");
        expect(existsSync(workspace)).toBe(true);
    });

    it("preserves a valid multi-repo workspace containing an extra repository even with force", () => {
        initRepo(join(sourceDir, "repo-a"));
        const result = createWorkspace(sourceDir, "feature");
        const foreign = join(result.workspacePath, "foreign");
        initRepo(foreign);
        spawnSync("git", ["switch", "-c", "feature"], { cwd: foreign, stdio: "pipe" });

        expect(() => removeWorkspace(sourceDir, "feature", { force: true }))
            .toThrow("contains unowned Git repository 'foreign'");
        expect(existsSync(result.workspacePath)).toBe(true);
        expect(existsSync(foreign)).toBe(true);
    });

    it("removes a workspace with worktrees and copied items", () => {
        initRepo(join(sourceDir, "repo-a"));
        writeFileSync(join(sourceDir, "readme.txt"), "hi");

        const wsResult = createWorkspace(sourceDir, "to-remove");
        expect(existsSync(wsResult.workspacePath)).toBe(true);

        const removeResult = removeWorkspace(sourceDir, "to-remove");
        expect(removeResult.errors).toHaveLength(0);
        expect(removeResult.removed).toContain("repo-a");
        expect(removeResult.removed).toContain("readme.txt");
        expect(existsSync(wsResult.workspacePath)).toBe(false);
        expect(readdirSync(tmpDir).some((name) => name.startsWith(".ccc-worktree-quarantine-")))
            .toBe(false);
    });

    it("reports errors for dirty worktree and removes with force", () => {
        initRepo(join(sourceDir, "repo-a"));

        const wsResult = createWorkspace(sourceDir, "dirty-test");
        writeFileSync(
            join(wsResult.workspacePath, "repo-a", "dirty.txt"),
            "uncommitted",
        );

        // Without force: should report error
        const result = removeWorkspace(sourceDir, "dirty-test");
        expect(result.errors.length).toBeGreaterThan(0);
        expect(readFileSync(
            join(wsResult.workspacePath, "repo-a", "dirty.txt"),
            "utf-8",
        )).toBe("uncommitted");
        expect(readdirSync(tmpDir).some((name) => name.startsWith(".ccc-worktree-quarantine-")))
            .toBe(false);

        // With force: should succeed
        const forceResult = removeWorkspace(sourceDir, "dirty-test", {
            force: true,
        });
        expect(forceResult.removed).toContain("repo-a");
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("handles source entries not present in workspace", () => {
        initRepo(join(sourceDir, "repo-a"));

        const wsResult = createWorkspace(sourceDir, "partial");
        expect(existsSync(wsResult.workspacePath)).toBe(true);

        // Add a new item to source after workspace was created
        writeFileSync(join(sourceDir, "new-file.txt"), "new");

        const removeResult = removeWorkspace(sourceDir, "partial");
        expect(removeResult.errors).toHaveLength(0);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("reports error for remaining files without force (M4 fix: no silent data loss)", () => {
        initRepo(join(sourceDir, "repo-a"));

        const wsResult = createWorkspace(sourceDir, "stray-test");

        // Add a stray file directly in workspace
        writeFileSync(join(wsResult.workspacePath, "stray.log"), "data");

        // Without force: should report remaining files as error
        const result = removeWorkspace(sourceDir, "stray-test");
        expect(result.errors.some((e) => /^stray\.log: is not in /.test(e))).toBe(true);
        // Nothing was removed
        expect(result.removed).toEqual([]);
        expect(existsSync(join(wsResult.workspacePath, "repo-a", ".git"))).toBe(true);
    });

    it("force-removes workspace with extra files", () => {
        initRepo(join(sourceDir, "repo-a"));

        const wsResult = createWorkspace(sourceDir, "extra-files");
        writeFileSync(join(wsResult.workspacePath, "stray.log"), "data");

        removeWorkspace(sourceDir, "extra-files", {
            force: true,
        });
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("removes workspace with copied directories", () => {
        initRepo(join(sourceDir, "repo-a"));
        mkdirSync(join(sourceDir, "shared"));
        writeFileSync(join(sourceDir, "shared", "data.txt"), "hello");

        const wsResult = createWorkspace(sourceDir, "nonsym-test");

        // Copied dir should exist and be removable
        expect(existsSync(join(wsResult.workspacePath, "shared", "data.txt"))).toBe(true);

        const removeResult = removeWorkspace(sourceDir, "nonsym-test");
        expect(removeResult.removed).toContain("repo-a");
        expect(removeResult.removed).toContain("shared");
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("fully removes workspace directory during cleanup", () => {
        initRepo(join(sourceDir, "repo-a"));

        const wsResult = createWorkspace(sourceDir, "clean-test");

        const removeResult = removeWorkspace(sourceDir, "clean-test");
        expect(removeResult.errors).toHaveLength(0);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });
});

// === Submodule Setup Tests ===

describe("needsSubmoduleSetup", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("returns null when directory is already a git repo", () => {
        initRepo(tmpDir);
        expect(needsSubmoduleSetup(tmpDir)).toBeNull();
    });

    it("returns null when no child git repos exist", () => {
        mkdirSync(join(tmpDir, "shared"));
        writeFileSync(join(tmpDir, "file.txt"), "hello");
        expect(needsSubmoduleSetup(tmpDir)).toBeNull();
    });

    it("returns child repo names when setup is needed", () => {
        initRepo(join(tmpDir, "frontend"));
        initRepo(join(tmpDir, "backend"));
        mkdirSync(join(tmpDir, "shared"));

        const result = needsSubmoduleSetup(tmpDir);
        expect(result).not.toBeNull();
        expect(result!.sort()).toEqual(["backend", "frontend"]);
    });
});

describe("initWithSubmodules", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("initializes git repo with submodules", () => {
        initRepo(join(tmpDir, "repo-a"));
        mkdirSync(join(tmpDir, "shared"));

        initWithSubmodules(tmpDir);

        // Top-level should now be a git repo
        expect(existsSync(join(tmpDir, ".git"))).toBe(true);

        // .gitmodules should exist with submodule config
        expect(existsSync(join(tmpDir, ".gitmodules"))).toBe(true);

        const gitmodules = readFileSync(
            join(tmpDir, ".gitmodules"),
            "utf-8",
        );
        expect(gitmodules).toContain("[submodule");
        expect(gitmodules).toContain("repo-a");
    });

    it("configures ignore = all and disables automatic submodule updates", () => {
        initRepo(join(tmpDir, "repo-a"));

        initWithSubmodules(tmpDir);

        const gitmodules = readFileSync(
            join(tmpDir, ".gitmodules"),
            "utf-8",
        );
        // ignore = all: parent won't report submodule changes as dirty
        expect(gitmodules).toContain("ignore = all");
        // update = none: recursive updates cannot reset active development
        expect(gitmodules).toContain("update = none");
    });

    it("uses remote URL when available", () => {
        // Create a bare "remote" and clone it into tmpDir
        const bareRepo = join(tmpDir, "bare-origin.git");
        spawnSync("git", ["init", "--bare", bareRepo], { stdio: "pipe" });

        const cloneDir = join(tmpDir, "workspace");
        mkdirSync(cloneDir);

        const repoInWorkspace = join(cloneDir, "my-repo");
        spawnSync("git", ["clone", bareRepo, repoInWorkspace], { stdio: "pipe" });
        spawnSync("git", ["config", "user.email", "t@t.com"], { cwd: repoInWorkspace, stdio: "pipe" });
        spawnSync("git", ["config", "user.name", "T"], { cwd: repoInWorkspace, stdio: "pipe" });
        spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: repoInWorkspace, stdio: "pipe" });
        writeFileSync(join(repoInWorkspace, "file.txt"), "content");
        spawnSync("git", ["add", "."], { cwd: repoInWorkspace, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "init"], { cwd: repoInWorkspace, stdio: "pipe" });

        const remoteUrl = spawnSync("git", ["config", "--null", "--get", "remote.origin.url"], {
            cwd: repoInWorkspace, encoding: "utf-8", stdio: "pipe",
        });
        expect(remoteUrl.error).toBeUndefined();
        expect(remoteUrl.status, remoteUrl.stderr).toBe(0);

        initWithSubmodules(cloneDir);

        const gitmodules = readFileSync(
            join(cloneDir, ".gitmodules"),
            "utf-8",
        );
        // Should use the remote URL, not a relative path
        const submoduleUrl = spawnSync("git", ["config", "-f", ".gitmodules", "--null", "--get", "submodule.my-repo.url"], {
            cwd: cloneDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(submoduleUrl.error).toBeUndefined();
        expect(submoduleUrl.status, submoduleUrl.stderr).toBe(0);
        expect(submoduleUrl.stdout).toBe(remoteUrl.stdout);
        expect(gitmodules).not.toContain("url = ./");
    });

    it("prefers master branch when it exists", () => {
        // initRepo creates a repo with default branch (master in test env)
        initRepo(join(tmpDir, "repo-a"));
        // Create another branch and switch to it
        spawnSync("git", ["checkout", "-b", "develop"], {
            cwd: join(tmpDir, "repo-a"),
            stdio: "pipe",
        });

        initWithSubmodules(tmpDir);

        const gitmodules = readFileSync(
            join(tmpDir, ".gitmodules"),
            "utf-8",
        );
        // Should pick master even though current branch is develop
        expect(gitmodules).toContain("branch = master");
    });

    it("tracks main before the current branch when master is absent", () => {
        const repo = join(tmpDir, "repo-a");
        initRepo(repo);
        const options = { cwd: repo, encoding: "utf-8" as const, stdio: "pipe" as const };
        expect(spawnSync("git", ["branch", "-M", "main"], options).status).toBe(0);
        expect(spawnSync("git", ["checkout", "-b", "develop"], options).status).toBe(0);

        initWithSubmodules(tmpDir);

        const tracking = spawnSync("git", ["config", "-f", ".gitmodules", "--get", "submodule.repo-a.branch"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(tracking.status).toBe(0);
        expect(tracking.stdout.trim()).toBe("main");
        expect(spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], options).stdout.trim()).toBe("develop");
    });

    it("registers a detached repository without inventing a tracking branch", () => {
        const repo = join(tmpDir, "repo-a");
        initRepo(repo);
        const options = { cwd: repo, encoding: "utf-8" as const, stdio: "pipe" as const };
        expect(spawnSync("git", ["branch", "-M", "develop"], options).status).toBe(0);
        expect(spawnSync("git", ["checkout", "--detach", "HEAD"], options).status).toBe(0);
        const head = spawnSync("git", ["rev-parse", "HEAD"], options).stdout.trim();

        initWithSubmodules(tmpDir);

        const tracking = spawnSync("git", ["config", "-f", ".gitmodules", "--get", "submodule.repo-a.branch"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(tracking.status).toBe(1);
        expect(tracking.stdout).toBe("");
        expect(spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], options).stdout.trim()).toBe("HEAD");
        expect(spawnSync("git", ["rev-parse", "HEAD"], options).stdout.trim()).toBe(head);
        const registered = spawnSync("git", ["ls-files", "--stage", "repo-a"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(registered.status).toBe(0);
        expect(registered.stdout.trim()).toBe(`160000 ${head} 0\trepo-a`);
    });

    it("falls back to current branch when no master/main", () => {
        initRepo(join(tmpDir, "repo-a"));
        // Rename master to something else
        spawnSync("git", ["branch", "-m", "master", "develop"], {
            cwd: join(tmpDir, "repo-a"),
            stdio: "pipe",
        });

        initWithSubmodules(tmpDir);

        const gitmodules = readFileSync(
            join(tmpDir, ".gitmodules"),
            "utf-8",
        );
        expect(gitmodules).toContain("branch = develop");
    });
});

// === Unified Mode Tests ===

describe("createWorkspace (unified mode)", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("creates single worktree when source is a git repo", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".env"), "SECRET=1");
        spawnSync("git", ["add", "."], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add env"], {
            cwd: tmpDir,
            stdio: "pipe",
        });

        const result = createWorkspace(tmpDir, "feature");

        expect(existsSync(result.workspacePath)).toBe(true);
        expect(result.created).toHaveLength(1);
        expect(result.created[0].action).toBe("worktree-new");
        expect(result.copied).toHaveLength(0);

        // .env should exist in worktree (part of git repo)
        expect(existsSync(join(result.workspacePath, ".env"))).toBe(true);
    });

    describe("chained workspace lifecycle", () => {
        let first: ReturnType<typeof createWorkspace> | undefined;
        let second: ReturnType<typeof createWorkspace> | undefined;

        beforeEach(() => {
            first = undefined;
            second = undefined;
            initRepo(tmpDir);
            initRepo(join(tmpDir, "nested"));
            first = createWorkspace(tmpDir, "first-workspace");
            expect(isValidWorktree(first.workspacePath, tmpDir)).toBe(true);
            expect(isValidWorktree(join(first.workspacePath, "nested"), join(tmpDir, "nested"))).toBe(true);
        });

        afterEach(() => {
            if (!first) return;
            try {
                // Also close the owned second workspace if an earlier assertion failed.
                if (second && existsSync(second.workspacePath)) {
                    const removed = removeWorkspace(first.workspacePath, "second-workspace");
                    expect(removed.errors).toEqual([]);
                    expect(existsSync(second.workspacePath)).toBe(false);
                }
            } finally {
                const removed = removeWorkspace(tmpDir, "first-workspace");
                expect(removed.errors).toEqual([]);
                expect(existsSync(first.workspacePath)).toBe(false);
            }
        });

        it("creates a clean chained workspace from an existing CCC worktree", () => {
            second = createWorkspace(first!.workspacePath, "second-workspace");
            expect(isValidWorktree(second.workspacePath, tmpDir)).toBe(true);
            expect(isValidWorktree(join(second.workspacePath, "nested"), join(tmpDir, "nested"))).toBe(true);
            expect(detectWorktreeWorkspaceBranch(second.workspacePath)).toBe("second-workspace");

            const removed = removeWorkspace(first!.workspacePath, "second-workspace");
            expect(removed.errors).toEqual([]);
            expect(existsSync(second.workspacePath)).toBe(false);
        });
    });

    it.skipIf(process.platform === "win32")(
        "removes chained workspaces without normalizing source or sibling Git links", () => {
            initRepo(tmpDir);
            const nestedSource = join(tmpDir, "nested");
            initRepo(nestedSource);
            const first = createWorkspace(tmpDir, "preserved-first");
            const second = createWorkspace(first.workspacePath, "removed-second");
            const sibling = createWorkspace(tmpDir, "preserved-sibling");
            const realGit = spawnSync("sh", ["-c", "command -v git"], {
                encoding: "utf-8", stdio: "pipe",
            }).stdout.trim();
            const preserved = [first.workspacePath, sibling.workspacePath].flatMap((workspace) =>
                [workspace, join(workspace, "nested")].map((worktree) => {
                    const gitFile = join(worktree, ".git");
                    const forward = readFileSync(gitFile, "utf-8");
                    expect(forward).not.toMatch(/^gitdir: (?:[/\\]|[A-Za-z]:)/);
                    const management = resolve(worktree, forward.trim().replace(/^gitdir:\s*/, ""));
                    const source = worktree === join(workspace, "nested") ? nestedSource : tmpDir;
                    return {
                        worktree, gitFile, management, forward,
                        common: join(source, ".git"),
                        backpointer: readFileSync(join(management, "gitdir"), "utf-8"),
                        head: readFileSync(join(management, "HEAD"), "utf-8"),
                    };
                }));
            const refs = [tmpDir, nestedSource].map((source) => ({
                source,
                head: readFileSync(join(source, ".git", "HEAD"), "utf-8"),
                before: spawnSync(realGit, ["show-ref", "--heads"], {
                    cwd: source, encoding: "utf-8", stdio: "pipe",
                }).stdout.split("\n"),
            }));
            const wrapperDirectory = join(tmpDir, "repair-normalization-wrapper");
            mkdirSync(wrapperDirectory);
            const trace = join(wrapperDirectory, "repairs");
            // Git 2.48+ repairs every registered worktree and defaults to absolute links.
            // Model that boundary on older Git using only this fixture's real registrations.
            writeFileSync(join(wrapperDirectory, "git"), [
                "#!/usr/bin/env node",
                "const fs = require('fs');",
                "const path = require('path');",
                "const { spawnSync } = require('child_process');",
                `const git = ${JSON.stringify(realGit)};`,
                `const links = ${JSON.stringify(preserved)};`,
                "const args = process.argv.slice(process.argv[3] === 'core.fsmonitor=false' ? 6 : 2);",
                "const result = spawnSync(git, args, { stdio: 'inherit' });",
                "if (result.status === 0 && args[0] === 'worktree' && args[1] === 'repair') {",
                "  const common = spawnSync(git, ['rev-parse', '--git-common-dir'], { encoding: 'utf8' });",
                "  const listed = spawnSync(git, ['worktree', 'list', '--porcelain', '-z'], { encoding: 'utf8' });",
                "  if (common.status !== 0 || listed.status !== 0) process.exit(91);",
                "  const directory = path.resolve(common.stdout.trim());",
                "  const registered = new Set(listed.stdout.split('\\0').filter(x => x.startsWith('worktree ')).map(x => x.slice(9)));",
                "  let normalized = 0;",
                "  for (const link of links) {",
                "    if (link.common !== directory || !registered.has(link.worktree) || !fs.existsSync(link.gitFile)) continue;",
                "    if (fs.readFileSync(link.gitFile, 'utf8') !== link.forward) continue;",
                "    fs.writeFileSync(link.gitFile, 'gitdir: ' + link.management + '\\n');",
                "    normalized++;",
                "  }",
                `  fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ normalized }) + '\\n');`,
                "}",
                "process.exit(result.status ?? 92);",
                "",
            ].join("\n"));
            chmodSync(join(wrapperDirectory, "git"), 0o755);
            const previousPath = process.env.PATH;
            process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
            const assertPreserved = (links: typeof preserved) => {
                for (const link of links) {
                    expect(readFileSync(link.gitFile, "utf-8")).toBe(link.forward);
                    expect(readFileSync(join(link.management, "gitdir"), "utf-8")).toBe(link.backpointer);
                    expect(readFileSync(join(link.management, "HEAD"), "utf-8")).toBe(link.head);
                    expect(isValidWorktree(link.worktree, dirname(link.common))).toBe(true);
                }
            };
            try {
                const secondRemoval = removeWorkspace(first.workspacePath, "removed-second");
                const repairs = existsSync(trace) ? readFileSync(trace, "utf-8") : "no repository-wide repair";
                expect(secondRemoval.errors, repairs).toEqual([]);
                expect(existsSync(second.workspacePath)).toBe(false);
                assertPreserved(preserved);
                expect(() => assertWorkspaceRootOwnership(first.workspacePath, tmpDir)).not.toThrow();
                for (const { source, head, before } of refs) {
                    expect(readFileSync(join(source, ".git", "HEAD"), "utf-8")).toBe(head);
                    expect(spawnSync(realGit, ["show-ref", "--heads"], {
                        cwd: source, encoding: "utf-8", stdio: "pipe",
                    }).stdout.split("\n")).toEqual(before);
                    const listed = spawnSync(realGit, ["worktree", "list", "--porcelain"], {
                        cwd: source, encoding: "utf-8", stdio: "pipe",
                    });
                    expect(listed.status, listed.stderr).toBe(0);
                    expect(listed.stdout).not.toContain("prunable");
                    expect(listed.stdout).not.toContain("refs/heads/removed-second");
                }
                const firstRemoval = removeWorkspace(tmpDir, "preserved-first");
                expect(firstRemoval.errors).toEqual([]);
                expect(existsSync(first.workspacePath)).toBe(false);
                assertPreserved(preserved.filter(({ worktree }) => worktree.startsWith(sibling.workspacePath)));
                expect(() => assertWorkspaceRootOwnership(sibling.workspacePath, tmpDir)).not.toThrow();
                for (const { source, head, before } of refs) {
                    expect(readFileSync(join(source, ".git", "HEAD"), "utf-8")).toBe(head);
                    expect(spawnSync(realGit, ["show-ref", "--heads"], {
                        cwd: source, encoding: "utf-8", stdio: "pipe",
                    }).stdout.split("\n")).toEqual(before);
                    const listed = spawnSync(realGit, ["worktree", "list", "--porcelain"], {
                        cwd: source, encoding: "utf-8", stdio: "pipe",
                    });
                    expect(listed.status, listed.stderr).toBe(0);
                    expect(listed.stdout).not.toContain("prunable");
                    expect(listed.stdout).not.toContain("refs/heads/preserved-first");
                    expect(listed.stdout).not.toContain("refs/heads/removed-second");
                }
            } finally {
                if (previousPath === undefined) delete process.env.PATH;
                else process.env.PATH = previousPath;
                for (const workspace of [second.workspacePath, first.workspacePath, sibling.workspacePath]) {
                    rmSync(workspace, { recursive: true, force: true });
                }
            }
        },
    );

    it.skipIf(process.platform === "win32").each([
        "unchanged", "forward-change", "forward-successor",
        "backpointer-change", "backpointer-successor", "path-successor",
    ] as const)("preserves chained worktree metadata after native removal fails: %s", (mutation) => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        const first = createWorkspace(tmpDir, "rollback-first");
        const second = createWorkspace(first.workspacePath, "rollback-second");
        const sibling = createWorkspace(tmpDir, "rollback-sibling");
        const target = join(second.workspacePath, "nested");
        const realGit = spawnSync("sh", ["-c", "command -v git"], {
            encoding: "utf-8", stdio: "pipe",
        }).stdout.trim();
        const git = (source: string, ...args: string[]): string => {
            const result = spawnSync(realGit, args, { cwd: source, encoding: "utf-8", stdio: "pipe" });
            expect(result.status, result.stderr).toBe(0);
            return result.stdout;
        };
        const metadata = (worktree: string) => {
            const gitFile = join(worktree, ".git");
            const forward = readFileSync(gitFile, "utf-8");
            const management = resolve(worktree, forward.trim().replace(/^gitdir:\s*/, ""));
            return {
                worktree, gitFile, management, forward,
                backpointer: readFileSync(join(management, "gitdir"), "utf-8"),
                head: readFileSync(join(management, "HEAD"), "utf-8"),
            };
        };
        const preserved = [first.workspacePath, sibling.workspacePath].flatMap((workspace) =>
            [metadata(workspace), metadata(join(workspace, "nested"))]);
        const targetBefore = metadata(target);
        const rootBefore = metadata(second.workspacePath);
        const repositories = [tmpDir, nestedSource].map((source) => ({
            source,
            head: readFileSync(join(source, ".git", "HEAD"), "utf-8"),
            refs: git(source, "show-ref", "--heads"),
            registrations: git(source, "worktree", "list", "--porcelain"),
        }));
        const wrapperDirectory = join(tmpDir, "remove-failure-wrapper");
        mkdirSync(wrapperDirectory);
        const trace = join(wrapperDirectory, "removed-target.json");
        writeFileSync(join(wrapperDirectory, "git"), [
            "#!/usr/bin/env node",
            "const fs = require('fs');",
            "const path = require('path');",
            "const { spawnSync } = require('child_process');",
            "const args = process.argv.slice(process.argv[3] === 'core.fsmonitor=false' ? 6 : 2);",
            `const git = ${JSON.stringify(realGit)};`,
            `const mutation = ${JSON.stringify(mutation)};`,
            "if (args[0] === 'worktree' && args[1] === 'remove' && path.basename(args[2]) === 'nested') {",
            "  const target = args[2];",
            "  const forwardFile = path.join(target, '.git');",
            "  const forward = fs.readFileSync(forwardFile, 'utf8');",
            "  const management = path.resolve(target, forward.trim().replace(/^gitdir:\\s*/, ''));",
            "  const backpointerFile = path.join(management, 'gitdir');",
            "  const backpointer = fs.readFileSync(backpointerFile, 'utf8');",
            // Native removal must retain the source environment. Only this independent
            // target identity probe needs Git to discover the quarantined checkout.
            "  const targetEnvironment = { ...process.env };",
            "  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete targetEnvironment[key];",
            "  const current = spawnSync(git, ['rev-parse', '--absolute-git-dir'], { cwd: target, encoding: 'utf8', env: targetEnvironment });",
            "  if (current.status !== 0 || path.resolve(current.stdout.trim()) !== management) process.exit(91);",
            "  let changedFile; let contents; let inode;",
            "  if (mutation === 'path-successor') {",
            `    fs.mkdirSync(${JSON.stringify(target)});`,
            `    fs.writeFileSync(${JSON.stringify(join(target, "successor.txt"))}, 'concurrent successor\\n');`,
            "  } else if (mutation !== 'unchanged') {",
            "    changedFile = mutation.startsWith('forward') ? forwardFile : backpointerFile;",
            "    contents = fs.readFileSync(changedFile, 'utf8');",
            "    if (mutation.endsWith('successor')) {",
            `      fs.renameSync(changedFile, ${JSON.stringify(join(wrapperDirectory, "retired-metadata"))});`,
            "    } else {",
            "      contents = mutation.startsWith('forward') ? 'gitdir: /ccc-concurrent-successor\\n' : '/ccc-concurrent-successor/.git\\n';",
            "    }",
            "    fs.writeFileSync(changedFile, contents);",
            "    inode = fs.lstatSync(changedFile).ino;",
            "  }",
            `  fs.writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ target, forwardFile, backpointerFile, forward, backpointer, changedFile, contents, inode }));`,
            "  process.stderr.write('fatal: injected native removal failure\\n');",
            "  process.exit(73);",
            "}",
            "const result = spawnSync(git, args, { stdio: 'inherit' });",
            "process.exit(result.status ?? 92);",
            "",
        ].join("\n"));
        chmodSync(join(wrapperDirectory, "git"), 0o755);
        const previousPath = process.env.PATH;
        process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
        try {
            const result = removeWorkspace(first.workspacePath, "rollback-second");
            expect(existsSync(trace),
                `native remove must observe the published target metadata: ${JSON.stringify(result.errors)}`,
            ).toBe(true);
            const attempted = JSON.parse(readFileSync(trace, "utf-8")) as {
                target: string; forwardFile: string; backpointerFile: string;
                forward: string; backpointer: string; changedFile?: string; contents?: string; inode?: number;
            };
            expect(result.removed).toEqual([]);
            expect(result.errors.join("; ")).toContain("injected native removal failure");
            expect(readFileSync(rootBefore.gitFile, "utf-8")).toBe(rootBefore.forward);
            expect(readFileSync(join(rootBefore.management, "gitdir"), "utf-8")).toBe(rootBefore.backpointer);
            for (const link of preserved) {
                expect(readFileSync(link.gitFile, "utf-8")).toBe(link.forward);
                expect(readFileSync(join(link.management, "gitdir"), "utf-8")).toBe(link.backpointer);
                expect(readFileSync(join(link.management, "HEAD"), "utf-8")).toBe(link.head);
            }
            for (const repository of repositories) {
                expect(readFileSync(join(repository.source, ".git", "HEAD"), "utf-8")).toBe(repository.head);
                expect(git(repository.source, "show-ref", "--heads")).toBe(repository.refs);
                const listed = git(repository.source, "worktree", "list", "--porcelain");
                for (const record of repository.registrations.trim().split("\n\n")) {
                    if (!record.startsWith(`worktree ${target}\n`)) expect(listed).toContain(`${record}\n`);
                }
                if (mutation === "unchanged") expect(listed).toBe(repository.registrations);
            }
            expect(() => assertWorkspaceRootOwnership(first.workspacePath, tmpDir)).not.toThrow();
            expect(() => assertWorkspaceRootOwnership(sibling.workspacePath, tmpDir)).not.toThrow();
            if (mutation === "unchanged") {
                expect(result.errors.join("; ")).not.toContain("quarantine rollback failed");
                expect(metadata(target)).toEqual(targetBefore);
                expect(existsSync(dirname(attempted.target))).toBe(false);
                expect(isValidWorktree(target, nestedSource)).toBe(true);
            } else {
                expect(result.errors.join("; ")).toContain("quarantine rollback failed");
                expect(readFileSync(join(attempted.target, "init.txt"), "utf-8")).toBe("init");
                if (mutation === "path-successor") {
                    expect(readFileSync(join(target, "successor.txt"), "utf-8")).toBe("concurrent successor\n");
                    expect(readFileSync(attempted.forwardFile, "utf-8")).toBe(attempted.forward);
                    expect(readFileSync(attempted.backpointerFile, "utf-8")).toBe(attempted.backpointer);
                } else {
                    expect(existsSync(target)).toBe(false);
                    expect(readFileSync(attempted.changedFile!, "utf-8")).toBe(attempted.contents);
                    expect(lstatSync(attempted.changedFile!).ino).toBe(attempted.inode);
                    if (mutation.endsWith("successor")) {
                        const expected = mutation.startsWith("forward") ? attempted.forward : attempted.backpointer;
                        expect(readFileSync(join(wrapperDirectory, "retired-metadata"), "utf-8")).toBe(expected);
                        expect(lstatSync(join(wrapperDirectory, "retired-metadata")).ino).not.toBe(attempted.inode);
                    }
                }
            }
        } finally {
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
            if (existsSync(trace)) {
                const attempted = JSON.parse(readFileSync(trace, "utf-8")) as { target: string };
                const quarantine = dirname(attempted.target);
                if (basename(quarantine).startsWith(".ccc-worktree-quarantine-")) {
                    rmSync(quarantine, { recursive: true, force: true });
                }
            }
            for (const workspace of [second.workspacePath, first.workspacePath, sibling.workspacePath]) {
                rmSync(workspace, { recursive: true, force: true });
            }
        }
    });

    it("keeps a workspace whose submodule has commits that exist nowhere else, until it is forced", () => {
        const git = (cwd: string, ...args: string[]): string => {
            const result = spawnSync("git", ["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
                cwd, encoding: "utf-8", stdio: "pipe",
            });
            expect(result.status, result.stderr).toBe(0);
            return result.stdout.trim();
        };
        const origin = join(tmpDir, "origin"), source = join(tmpDir, "source");
        initRepo(origin);
        initRepo(source);
        // The submodule came after the workspaces, so CCC could not link it to the source.
        const branches = ["clean", "work", "forced"].map((branch) => createWorkspace(source, branch).workspacePath);
        git(source, "submodule", "add", origin, "lib");
        git(source, "commit", "-m", "add lib");
        const added = git(source, "rev-parse", "HEAD");
        const [clean, opened, forced] = branches.map((workspace) => {
            git(workspace, "merge", added);
            git(workspace, "submodule", "update", "--init");
            return { workspace, submodule: join(workspace, "lib") };
        });

        expect(removeWorkspace(source, "clean").errors).toEqual([]);
        expect(existsSync(clean.workspace)).toBe(false);

        const { workspace, submodule } = opened;
        const refused = (state: string): void => {
            const { removed, errors } = removeWorkspace(source, "work");
            expect(removed, state).toEqual([]);
            expect(errors, state).toEqual([
                "submodules contain commits that exist nowhere else (\"lib\"), push them or use --force to delete them",
            ]);
            expect(existsSync(workspace), state).toBe(true);
        };
        writeFileSync(join(submodule, "init.txt"), "stashed");
        git(submodule, "stash");
        refused("stash");
        git(submodule, "stash", "drop");
        git(submodule, "commit", "--allow-empty", "-m", "only here");
        git(workspace, "commit", "-am", "use it");
        refused("commit");
        git(submodule, "push", "origin", "HEAD:refs/heads/kept");
        expect(removeWorkspace(source, "work").errors, "pushed").toEqual([]);

        git(forced.submodule, "commit", "--allow-empty", "-m", "only here");
        git(forced.workspace, "commit", "-am", "use it");
        expect(removeWorkspace(source, "forced", { force: true }).errors).toEqual([]);
        expect(existsSync(forced.workspace)).toBe(false);
    });

    it("creates and removes a linked worktree for a tracked submodule", () => {
        initRepo(join(tmpDir, "repo-a"));
        mkdirSync(join(tmpDir, ".claude"));
        writeFileSync(join(tmpDir, ".claude", "settings.json"), "{}");

        initWithSubmodules(tmpDir);
        const sourceSubmodule = join(tmpDir, "repo-a");
        const sourceBranchBefore = spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim();
        const sourceHeadBefore = spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim();
        const sourceStatusBefore = spawnSync(
            "git",
            ["status", "--porcelain=v1"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout;
        writeFileSync(join(sourceSubmodule, "source-only.txt"), "preserve");
        const dirtySourceStatus = spawnSync(
            "git",
            ["status", "--porcelain=v1"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout;

        const result = createWorkspace(tmpDir, "feature");
        const submoduleWorktree = join(result.workspacePath, "repo-a");

        expect(existsSync(result.workspacePath)).toBe(true);
        expect(result.created.length).toBeGreaterThanOrEqual(1);

        // .claude should exist in worktree (tracked by parent git repo)
        expect(
            existsSync(join(result.workspacePath, ".claude", "settings.json")),
        ).toBe(true);

        expect(
            existsSync(join(submoduleWorktree, "init.txt")),
        ).toBe(true);
        expect(isValidWorktree(submoduleWorktree, sourceSubmodule)).toBe(true);
        expect(spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: submoduleWorktree, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim()).toBe("feature");
        expect(result.created.map(({ name }) => name)).toContain("repo-a");
        expect(spawnSync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim()).toBe(sourceBranchBefore);
        expect(spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim()).toBe(sourceHeadBefore);
        expect(spawnSync(
            "git",
            ["status", "--porcelain=v1"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout).toBe(dirtySourceStatus);
        expect(readFileSync(join(sourceSubmodule, "source-only.txt"), "utf-8"))
            .toBe("preserve");
        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            "/project/feature",
        );
        const submoduleCommonGitDirectory = spawnSync(
            "git",
            ["rev-parse", "--git-common-dir"],
            {
                cwd: sourceSubmodule,
                encoding: "utf-8",
                stdio: "pipe",
            },
        ).stdout.trim();
        expect(mounts.some(({ hostPath, presence }) => (
            hostPath === resolve(sourceSubmodule, submoduleCommonGitDirectory)
            && presence === "core"
        ))).toBe(true);

        const removed = removeWorkspace(tmpDir, "feature");
        expect(removed.errors).toEqual([]);
        expect(removed.removed).toContain("repo-a");
        expect(spawnSync(
            "git",
            ["worktree", "list", "--porcelain"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout).not.toContain(submoduleWorktree);
        expect(sourceStatusBefore).not.toBe(dirtySourceStatus);
    });

    it("creates and projects a tracked Gitlink without .gitmodules", () => {
        initRepo(tmpDir);
        const sourceSubmodule = join(tmpDir, "services", "catchy-api");
        initRepo(sourceSubmodule);
        const submoduleHead = spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim();
        const tracked = spawnSync(
            "git",
            [
                "update-index",
                "--add",
                "--cacheinfo",
                `160000,${submoduleHead},services/catchy-api`,
            ],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        );
        expect(tracked.status, tracked.stderr).toBe(0);
        expect(spawnSync(
            "git",
            ["commit", "-m", "track API Gitlink without metadata"],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(existsSync(join(tmpDir, ".gitmodules"))).toBe(false);
        expect(spawnSync(
            "git",
            ["ls-files", "--stage", "--", "services/catchy-api"],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).stdout).toMatch(/^160000 /);

        const result = createWorkspace(tmpDir, "gitlink-only");
        const workspaceSubmodule = join(
            result.workspacePath,
            "services",
            "catchy-api",
        );

        expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
        expect(result.created.map(({ name }) => name))
            .toContain("services/catchy-api");
        const containerWorkspace = "/project/catchy-secrets--gitlink-only";
        const workspaceGitFile = join(workspaceSubmodule, ".git");
        const createdForwardPointer = readFileSync(workspaceGitFile, "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        expect(createdForwardPointer).not.toMatch(/^[A-Za-z]:[\\/]/);
        expect(createdForwardPointer).not.toMatch(/^\//);
        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            containerWorkspace,
        );
        const forwardPointer = readFileSync(workspaceGitFile, "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        expect(forwardPointer).not.toMatch(/^[A-Za-z]:[\\/]/);
        expect(forwardPointer).not.toMatch(/^\//);
        expect(mounts.some(({ containerPath }) => (
            containerPath === "/project/services/catchy-api/.git"
        ))).toBe(true);
        expect(mounts.some(({ hostPath, containerPath }) => (
            hostPath.endsWith(".ccc-container-gitdir")
            && readFileSync(hostPath, "utf-8")
            === `${containerWorkspace}/services/catchy-api/.git\n`
            && containerPath.endsWith("/gitdir")
        ))).toBe(true);

        const removed = removeWorkspace(tmpDir, "gitlink-only");
        expect(removed.errors).toEqual([]);
        expect(removed.removed).toContain("services/catchy-api");
    });

    it("repairs absolute root and tracked Gitlink pointers in a reused workspace", () => {
        initRepo(tmpDir);
        const sourceSubmodule = join(tmpDir, "services", "catchy-api");
        initRepo(sourceSubmodule);
        const submoduleHead = spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            { cwd: sourceSubmodule, encoding: "utf-8", stdio: "pipe" },
        ).stdout.trim();
        expect(spawnSync(
            "git",
            [
                "update-index",
                "--add",
                "--cacheinfo",
                `160000,${submoduleHead},services/catchy-api`,
            ],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(spawnSync(
            "git",
            ["commit", "-m", "track API Gitlink"],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);

        const result = createWorkspace(tmpDir, "reuse-portable");
        const gitFiles = [
            join(result.workspacePath, ".git"),
            join(result.workspacePath, "services", "catchy-api", ".git"),
        ];
        for (const gitFile of gitFiles) {
            const relativePointer = readFileSync(gitFile, "utf-8")
                .trim()
                .replace(/^gitdir:\s*/, "");
            const absolutePointer = resolve(dirname(gitFile), relativePointer);
            writeFileSync(gitFile, `gitdir: ${absolutePointer}\n`);
            expect(readFileSync(gitFile, "utf-8")).toContain(absolutePointer);
        }

        const repaired = repairWorkspace(
            tmpDir,
            result.workspacePath,
            "reuse-portable",
        );

        expect(repaired).toEqual([]);
        for (const gitFile of gitFiles) {
            const pointer = readFileSync(gitFile, "utf-8")
                .trim()
                .replace(/^gitdir:\s*/, "");
            expect(pointer).not.toMatch(/^[A-Za-z]:[\\/]/);
            expect(pointer).not.toMatch(/^\//);
        }
        const nestedStatus = spawnSync(
            "git",
            ["status", "--short"],
            {
                cwd: join(result.workspacePath, "services", "catchy-api"),
                encoding: "utf-8",
                stdio: "pipe",
            },
        );
        expect(nestedStatus.status, nestedStatus.stderr).toBe(0);

        const removed = removeWorkspace(tmpDir, "reuse-portable");
        expect(removed.errors).toEqual([]);
    });

    it("preserves a foreign registered worktree at a tracked Gitlink destination", () => {
        const foreignSource = join(
            dirname(tmpDir),
            `${basename(tmpDir)}-foreign-worktree`,
        );
        try {
            initRepo(tmpDir);
            const expectedSource = join(tmpDir, "services", "catchy-api");
            initRepo(expectedSource);
            spawnSync("git", ["add", "services/catchy-api"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            spawnSync("git", ["commit", "-m", "track API Gitlink"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            const result = createWorkspace(tmpDir, "foreign-preserve");
            const destination = join(
                result.workspacePath,
                "services",
                "catchy-api",
            );
            expect(spawnSync(
                "git",
                ["worktree", "remove", "--force", destination],
                { cwd: expectedSource, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);

            initRepo(foreignSource);
            expect(spawnSync(
                "git",
                ["branch", "foreign-preserve"],
                { cwd: foreignSource, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            expect(spawnSync(
                "git",
                ["worktree", "add", destination, "foreign-preserve"],
                { cwd: foreignSource, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            const foreignGitFile = join(destination, ".git");
            const beforeRepair = readFileSync(foreignGitFile, "utf-8");

            const repaired = repairWorkspace(
                tmpDir,
                result.workspacePath,
                "foreign-preserve",
            );

            expect(repaired).toEqual([]);
            expect(readFileSync(foreignGitFile, "utf-8")).toBe(beforeRepair);
            expect(isValidWorktree(destination, foreignSource)).toBe(true);
            expect(isValidWorktree(destination, expectedSource)).toBe(false);

            expect(spawnSync(
                "git",
                ["worktree", "remove", "--force", destination],
                { cwd: foreignSource, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            expect(repairWorkspace(
                tmpDir,
                result.workspacePath,
                "foreign-preserve",
            ).map(({ name }) => name)).toContain("services/catchy-api");
            const removed = removeWorkspace(tmpDir, "foreign-preserve");
            expect(removed.errors).toEqual([]);
        } finally {
            rmSync(foreignSource, { recursive: true, force: true });
        }
    });

    it("owns absorbed tracked Gitlink storage by its index path without .gitmodules", () => {
        const origin = join(dirname(tmpDir), `${basename(tmpDir)}-gitlink-origin`);
        try {
            initRepo(tmpDir);
            initRepo(origin);
            expect(spawnSync(
                "git",
                [
                    "-c",
                    "protocol.file.allow=always",
                    "submodule",
                    "add",
                    origin,
                    "services/catchy-api",
                ],
                { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            expect(spawnSync(
                "git",
                ["commit", "-am", "add absorbed API submodule"],
                { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            expect(spawnSync(
                "git",
                ["rm", ".gitmodules"],
                { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            expect(spawnSync(
                "git",
                ["commit", "-m", "retain Gitlink without metadata"],
                { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
            ).status).toBe(0);
            const sourceSubmodule = join(tmpDir, "services", "catchy-api");
            expect(lstatSync(join(sourceSubmodule, ".git")).isFile()).toBe(true);

            const result = createWorkspace(tmpDir, "absorbed-gitlink-only");
            const workspaceSubmodule = join(
                result.workspacePath,
                "services",
                "catchy-api",
            );

            expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
            expect(result.created.map(({ name }) => name))
                .toContain("services/catchy-api");
            const removed = removeWorkspace(tmpDir, "absorbed-gitlink-only");
            expect(removed.errors).toEqual([]);
            expect(removed.removed).toContain("services/catchy-api");
        } finally {
            rmSync(origin, { recursive: true, force: true });
        }
    });

    it("fails without initializing an unavailable tracked submodule", () => {
        initRepo(join(tmpDir, "repo-a"));
        initWithSubmodules(tmpDir);
        const sourceSubmodule = join(tmpDir, "repo-a");
        const deinitialized = spawnSync(
            "git",
            ["submodule", "deinit", "--force", "--", "repo-a"],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        );
        expect(deinitialized.status, deinitialized.stderr).toBe(0);
        expect(existsSync(join(sourceSubmodule, ".git"))).toBe(false);

        const workspacePath = getWorkspacePath(tmpDir, "unavailable-submodule");
        expect(() => createWorkspace(tmpDir, "unavailable-submodule"))
            .toThrow("Tracked submodule repository is not initialized");
        expect(existsSync(workspacePath)).toBe(false);
        expect(existsSync(join(sourceSubmodule, ".git"))).toBe(false);
        expect(branchExistsInRepo(tmpDir, "unavailable-submodule")).toBe("none");
    });

    it("rejects a tracked submodule whose Git directory belongs to another repository", () => {
        const parent = join(tmpDir, "parent");
        const origin = join(tmpDir, "origin");
        const external = join(tmpDir, "external");
        initRepo(parent);
        initRepo(origin);
        initRepo(external);
        const added = spawnSync(
            "git",
            [
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                origin,
                "repo-a",
            ],
            { cwd: parent, encoding: "utf-8", stdio: "pipe" },
        );
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], {
            cwd: parent,
            stdio: "pipe",
        });
        const externalBranchesBefore = spawnSync(
            "git",
            ["for-each-ref", "--format=%(refname)", "refs/heads"],
            { cwd: external, encoding: "utf-8", stdio: "pipe" },
        ).stdout;
        overwriteGitFixtureFile(
            join(parent, "repo-a", ".git"),
            `gitdir: ${join(external, ".git")}\n`,
        );

        expect(() => createWorkspace(parent, "forged-submodule"))
            .toThrow("metadata is not owned by its parent");
        expect(existsSync(getWorkspacePath(parent, "forged-submodule")))
            .toBe(false);
        expect(spawnSync(
            "git",
            ["for-each-ref", "--format=%(refname)", "refs/heads"],
            { cwd: external, encoding: "utf-8", stdio: "pipe" },
        ).stdout).toBe(externalBranchesBefore);
    });

    it("rejects tracked submodule storage reached through a symlinked ancestor", () => {
        const parent = join(tmpDir, "symlink-parent");
        const origin = join(tmpDir, "symlink-origin");
        const externalStorage = join(tmpDir, "external-module-storage");
        initRepo(parent);
        initRepo(origin);
        const added = spawnSync(
            "git",
            [
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                origin,
                "group/repo-a",
            ],
            { cwd: parent, encoding: "utf-8", stdio: "pipe" },
        );
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add nested submodule"], {
            cwd: parent,
            stdio: "pipe",
        });
        const moduleGroup = join(parent, ".git", "modules", "group");
        renameSync(moduleGroup, externalStorage);
        symlinkSync(
            externalStorage,
            moduleGroup,
            process.platform === "win32" ? "junction" : "dir",
        );

        expect(() => createWorkspace(parent, "symlinked-submodule"))
            .toThrow("metadata is not owned by its parent");
        expect(existsSync(getWorkspacePath(parent, "symlinked-submodule")))
            .toBe(false);
    });

    it("leaves ignored nested git repositories unmanaged", () => {
        // Top-level is a git repo
        initRepo(tmpDir);

        writeFileSync(join(tmpDir, ".gitignore"), "frontend/\nbackend/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested repos"], { cwd: tmpDir, stdio: "pipe" });

        // Create nested git repos (not submodules, gitignored by parent)
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "export default {}");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        initRepo(join(tmpDir, "backend"));
        writeFileSync(join(tmpDir, "backend", "server.ts"), "export default {}");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "backend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add server"], { cwd: join(tmpDir, "backend"), stdio: "pipe" });

        expect(spawnSync("git", ["check-ignore", "frontend"], { cwd: tmpDir, stdio: "pipe" }).status).toBe(0);
        expect(spawnSync("git", ["check-ignore", "backend"], { cwd: tmpDir, stdio: "pipe" }).status).toBe(0);

        const result = createWorkspace(tmpDir, "feature");

        expect(existsSync(result.workspacePath)).toBe(true);

        const createdNames = result.created.map((c) => c.name).sort();
        expect(createdNames).not.toContain("frontend");
        expect(createdNames).not.toContain("backend");
        expect(existsSync(join(result.workspacePath, "frontend"))).toBe(false);
        expect(existsSync(join(result.workspacePath, "backend"))).toBe(false);
        expect(branchExistsInRepo(tmpDir, "feature")).toBe("local");
        expect(branchExistsInRepo(join(tmpDir, "frontend"), "feature")).toBe("none");
        expect(branchExistsInRepo(join(tmpDir, "backend"), "feature")).toBe("none");
    });

    it("does not discover deeply nested ignored Git repositories", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/private/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });

        const nestedRepo = join(tmpDir, "services", "private", "api");
        initRepo(nestedRepo);
        writeFileSync(join(nestedRepo, "server.ts"), "export const api = true;");
        spawnSync("git", ["add", "."], { cwd: nestedRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add api"], {
            cwd: nestedRepo,
            stdio: "pipe",
        });

        const result = createWorkspace(tmpDir, "deep-feature");
        const nestedWorktree = join(result.workspacePath, "services", "private", "api");

        expect(result.created.map(({ name }) => name))
            .not.toContain("services/private/api");
        expect(existsSync(nestedWorktree)).toBe(false);

        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(listed.status).toBe(0);
        expect(listed.stdout).not.toContain(`worktree ${gitFixturePath(nestedWorktree)}`);
        expect(detectWorktreeWorkspaceBranch(result.workspacePath))
            .toBe("deep-feature");

        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            "/project/deep-feature",
        );
        expect(mounts.some(({ hostPath }) => (
            hostPath === join(nestedRepo, ".git")
        ))).toBe(false);
    });

    it("does not recurse into ignored repositories", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "vendor/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore vendor"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const outerRepo = join(tmpDir, "vendor", "platform");
        initRepo(outerRepo);
        writeFileSync(join(outerRepo, ".gitignore"), "plugins/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: outerRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore plugins"], {
            cwd: outerRepo,
            stdio: "pipe",
        });
        const innerRepo = join(outerRepo, "plugins", "tool");
        initRepo(innerRepo);

        const result = createWorkspace(tmpDir, "recursive-feature");
        const outerWorktree = join(result.workspacePath, "vendor", "platform");
        const innerWorktree = join(outerWorktree, "plugins", "tool");

        expect(result.created.map(({ name }) => name)).toEqual([
            basename(tmpDir),
        ]);
        expect(existsSync(outerWorktree)).toBe(false);
        expect(existsSync(innerWorktree)).toBe(false);
        expect(branchExistsInRepo(outerRepo, "recursive-feature")).toBe("none");
        expect(branchExistsInRepo(innerRepo, "recursive-feature")).toBe("none");
        expect(detectWorktreeWorkspaceBranch(result.workspacePath))
            .toBe("recursive-feature");
    });

    it("does not manage submodules owned only by an ignored repository", () => {
        const submoduleOrigin = join(dirname(tmpDir), `${basename(tmpDir)}-submodule-origin`);
        try {
            initRepo(tmpDir);
            writeFileSync(join(tmpDir, ".gitignore"), "vendor/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore vendor"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            initRepo(submoduleOrigin);
            writeFileSync(join(submoduleOrigin, "child.txt"), "child");
            spawnSync("git", ["add", "child.txt"], {
                cwd: submoduleOrigin,
                stdio: "pipe",
            });
            spawnSync("git", ["commit", "-m", "add child"], {
                cwd: submoduleOrigin,
                stdio: "pipe",
            });
            const outerRepo = join(tmpDir, "vendor", "platform");
            initRepo(outerRepo);
            spawnSync("git", ["config", "protocol.file.allow", "always"], {
                cwd: outerRepo,
                stdio: "pipe",
            });
            const added = spawnSync(
                "git",
                [
                    "-c",
                    "protocol.file.allow=always",
                    "submodule",
                    "add",
                    submoduleOrigin,
                    "modules/child",
                ],
                { cwd: outerRepo, encoding: "utf-8", stdio: "pipe" },
            );
            expect(added.status, added.stderr).toBe(0);
            spawnSync("git", ["commit", "-am", "add child submodule"], {
                cwd: outerRepo,
                stdio: "pipe",
            });
            const childSource = join(outerRepo, "modules", "child");
            const sourceBranchBefore = spawnSync(
                "git",
                ["rev-parse", "--abbrev-ref", "HEAD"],
                { cwd: childSource, encoding: "utf-8", stdio: "pipe" },
            ).stdout.trim();
            const sourceStatusBefore = spawnSync(
                "git",
                ["status", "--porcelain=v1"],
                { cwd: childSource, encoding: "utf-8", stdio: "pipe" },
            ).stdout;

            const previousAllowedProtocol = process.env.GIT_ALLOW_PROTOCOL;
            process.env.GIT_ALLOW_PROTOCOL = "file";
            let result: ReturnType<typeof createWorkspace>;
            try {
                result = createWorkspace(tmpDir, "nested-submodule");
            } finally {
                if (previousAllowedProtocol === undefined) {
                    delete process.env.GIT_ALLOW_PROTOCOL;
                } else {
                    process.env.GIT_ALLOW_PROTOCOL = previousAllowedProtocol;
                }
            }

            const childWorktree = join(
                result.workspacePath,
                "vendor",
                "platform",
                "modules",
                "child",
            );
            expect(existsSync(childWorktree)).toBe(false);
            expect(result.created.map(({ name }) => name))
                .not.toContain("vendor/platform/modules/child");
            expect(branchExistsInRepo(childSource, "nested-submodule"))
                .toBe("none");
            expect(spawnSync(
                "git",
                ["rev-parse", "--abbrev-ref", "HEAD"],
                { cwd: childSource, encoding: "utf-8", stdio: "pipe" },
            ).stdout.trim()).toBe(sourceBranchBefore);
            expect(spawnSync(
                "git",
                ["status", "--porcelain=v1"],
                { cwd: childSource, encoding: "utf-8", stdio: "pipe" },
            ).stdout).toBe(sourceStatusBefore);
        } finally {
            rmSync(submoduleOrigin, { recursive: true, force: true });
        }
    });

    it("rejects direct nested repositories whose git metadata is a symlink", () => {
        const externalRepo = join(dirname(tmpDir), `${basename(tmpDir)}-external`);
        try {
            initRepo(tmpDir);
            initRepo(externalRepo);
            const nestedRepo = join(tmpDir, "nested");
            mkdirSync(nestedRepo);
            symlinkSync(
                join(externalRepo, ".git"),
                join(nestedRepo, ".git"),
                process.platform === "win32" ? "junction" : "dir",
            );

            expect(() => createWorkspace(tmpDir, "metadata-symlink"))
                .toThrow("metadata is a symbolic link");
            expect(branchExistsInRepo(externalRepo, "metadata-symlink"))
                .toBe("none");
            expect(existsSync(getWorkspacePath(tmpDir, "metadata-symlink")))
                .toBe(false);
        } finally {
            rmSync(externalRepo, { recursive: true, force: true });
        }
    });

    it("does not inspect ignored repositories whose git file points elsewhere", () => {
        const externalRepo = join(dirname(tmpDir), `${basename(tmpDir)}-external-gitfile`);
        try {
            initRepo(tmpDir);
            writeFileSync(join(tmpDir, ".gitignore"), "nested/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore nested"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            initRepo(externalRepo);
            const nestedRepo = join(tmpDir, "nested");
            mkdirSync(nestedRepo);
            writeFileSync(
                join(nestedRepo, ".git"),
                `gitdir: ${join(externalRepo, ".git")}\n`,
            );

            const result = createWorkspace(tmpDir, "external-gitfile");
            expect(existsSync(join(result.workspacePath, "nested"))).toBe(false);
            expect(branchExistsInRepo(externalRepo, "external-gitfile"))
                .toBe("none");
        } finally {
            rmSync(externalRepo, { recursive: true, force: true });
        }
    });

    it("does not mutate an ignored nested repository that is itself a worktree", () => {
        const externalRepo = join(dirname(tmpDir), `${basename(tmpDir)}-source-worktree`);
        try {
            initRepo(tmpDir);
            writeFileSync(join(tmpDir, ".gitignore"), "nested/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore nested"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            initRepo(externalRepo);
            const nestedRepo = join(tmpDir, "nested");
            const added = spawnSync(
                "git",
                ["worktree", "add", "-b", "nested-source", nestedRepo],
                { cwd: externalRepo, encoding: "utf-8", stdio: "pipe" },
            );
            expect(added.status, added.stderr).toBe(0);

            const result = createWorkspace(tmpDir, "external-worktree");
            expect(existsSync(join(result.workspacePath, "nested"))).toBe(false);
            expect(branchExistsInRepo(externalRepo, "external-worktree"))
                .toBe("none");
        } finally {
            rmSync(externalRepo, { recursive: true, force: true });
        }
    });

    it("does not traverse deep repository chains below an ignored root", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "l01/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore deep chain"], {
            cwd: tmpDir,
            stdio: "pipe",
        });

        let repository = tmpDir;
        const names: string[] = [];
        for (let depth = 1; depth <= 21; depth += 1) {
            const name = `l${String(depth).padStart(2, "0")}`;
            repository = join(repository, name);
            names.push(name);
            initRepo(repository);
            if (depth < 21) {
                const next = `l${String(depth + 1).padStart(2, "0")}`;
                writeFileSync(join(repository, ".gitignore"), `${next}/\n`);
                spawnSync("git", ["add", ".gitignore"], {
                    cwd: repository,
                    stdio: "pipe",
                });
                spawnSync("git", ["commit", "-m", `ignore ${next}`], {
                    cwd: repository,
                    stdio: "pipe",
                });
            }
        }

        const result = createWorkspace(tmpDir, "deep-chain");
        const deepestName = names.join("/");
        const deepestWorktree = join(result.workspacePath, ...names);

        expect(result.created.map(({ name }) => name)).not.toContain(deepestName);
        expect(existsSync(deepestWorktree)).toBe(false);
        expect(branchExistsInRepo(repository, "deep-chain")).toBe("none");
    });

    it("does not recursively enumerate untracked repositories below ordinary directories", () => {
        initRepo(tmpDir);
        const nestedRepo = join(tmpDir, "packages", "service");
        initRepo(nestedRepo);

        const result = createWorkspace(tmpDir, "bounded-nested-scan");

        expect(result.created.map(({ name }) => name))
            .not.toContain("packages/service");
        expect(existsSync(join(result.workspacePath, "packages", "service")))
            .toBe(false);
        expect(branchExistsInRepo(nestedRepo, "bounded-nested-scan"))
            .toBe("none");
    });
});

describe("repairWorkspace", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("creates worktrees for missing nested git repos in existing workspace", () => {
        // Setup: top-level git repo with nested repos
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "export default {}");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        // Create workspace (which now handles nested repos)
        const wsResult = createWorkspace(tmpDir, "repair-test");

        // Simulate a new nested repo added AFTER workspace was created
        initRepo(join(tmpDir, "backend"));
        writeFileSync(join(tmpDir, "backend", "server.ts"), "export default {}");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "backend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add server"], { cwd: join(tmpDir, "backend"), stdio: "pipe" });

        // backend/ doesn't exist in workspace yet
        expect(existsSync(join(wsResult.workspacePath, "backend", "server.ts"))).toBe(false);

        // Repair should create the missing worktree
        const repaired = repairWorkspace(tmpDir, wsResult.workspacePath, "repair-test");

        expect(repaired.length).toBeGreaterThanOrEqual(1);
        const repairedNames = repaired.map((r) => r.name);
        expect(repairedNames).toContain("backend");

        // backend files should now exist
        expect(existsSync(join(wsResult.workspacePath, "backend", "server.ts"))).toBe(true);
    });

    it.skipIf(process.platform === "win32")("rolls back nested creation when pointer normalization races", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "backend");
        initRepo(nestedSource);
        const branch = "normalize-rollback";
        const wsPath = getWorkspacePath(tmpDir, branch);
        expect(spawnSync(
            "git",
            ["worktree", "add", "-b", branch, wsPath],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        const rootGitFile = join(wsPath, ".git");
        const originalRootGit = readFileSync(rootGitFile, "utf-8");
        const nestedWorktree = join(wsPath, "backend");

        try {
            expect(() => withGitMetadataMutation(
                rootGitFile,
                nestedWorktree,
                () => repairWorkspace(tmpDir, wsPath, branch),
            )).toThrow(/metadata changed|metadata is invalid|ownership could not be verified/i);
            expect(existsSync(nestedWorktree)).toBe(false);
            expect(branchExistsInRepo(nestedSource, branch)).toBe("none");
        } finally {
            writeFileSync(rootGitFile, originalRootGit);
        }

        expect(spawnSync(
            "git",
            ["worktree", "remove", "--force", wsPath],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(spawnSync(
            "git",
            ["branch", "-D", branch],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
    });

    it("does not repair a repository added beneath an ignored path", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/private/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const wsResult = createWorkspace(tmpDir, "deep-repair");
        const nestedRepo = join(tmpDir, "services", "private", "api");
        initRepo(nestedRepo);

        const repaired = repairWorkspace(
            tmpDir,
            wsResult.workspacePath,
            "deep-repair",
        );
        const nestedWorktree = join(
            wsResult.workspacePath,
            "services",
            "private",
            "api",
        );

        expect(repaired.map(({ name }) => name))
            .not.toContain("services/private/api");
        expect(existsSync(nestedWorktree)).toBe(false);
        expect(branchExistsInRepo(nestedRepo, "deep-repair")).toBe("none");
    });

    it("does not create descendants beneath a broken nested repository", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "vendor/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore vendor"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const outerRepo = join(tmpDir, "vendor", "platform");
        initRepo(outerRepo);
        writeFileSync(join(outerRepo, ".gitignore"), "plugins/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: outerRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore plugins"], {
            cwd: outerRepo,
            stdio: "pipe",
        });
        const innerRepo = join(outerRepo, "plugins", "tool");
        initRepo(innerRepo);
        const wsResult = createWorkspace(tmpDir, "broken-parent");
        const outerWorktree = join(wsResult.workspacePath, "vendor", "platform");
        const innerWorktree = join(outerWorktree, "plugins", "tool");
        spawnSync("git", ["worktree", "remove", "--force", innerWorktree], {
            cwd: innerRepo,
            stdio: "pipe",
        });
        spawnSync("git", ["worktree", "remove", "--force", outerWorktree], {
            cwd: outerRepo,
            stdio: "pipe",
        });
        mkdirSync(outerWorktree, { recursive: true });
        writeFileSync(join(outerWorktree, "preserve.txt"), "preserve");

        const repaired = repairWorkspace(
            tmpDir,
            wsResult.workspacePath,
            "broken-parent",
        );

        expect(repaired).toEqual([]);
        expect(readFileSync(join(outerWorktree, "preserve.txt"), "utf-8"))
            .toBe("preserve");
        expect(existsSync(innerWorktree)).toBe(false);
    });

    it("does not enter a symlinked destination for an ignored repository", () => {
        const external = join(dirname(tmpDir), `${basename(tmpDir)}-destination`);
        try {
            initRepo(tmpDir);
            writeFileSync(join(tmpDir, ".gitignore"), "services/private/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore nested services"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            const wsResult = createWorkspace(tmpDir, "parent-symlink");
            mkdirSync(external);
            symlinkSync(
                external,
                join(wsResult.workspacePath, "services"),
                process.platform === "win32" ? "junction" : "dir",
            );
            initRepo(join(tmpDir, "services", "private", "api"));

            expect(repairWorkspace(
                tmpDir,
                wsResult.workspacePath,
                "parent-symlink",
            )).toEqual([]);
            expect(readdirSync(external)).toEqual([]);
        } finally {
            rmSync(external, { recursive: true, force: true });
        }
    });

    it("rolls back nested worktrees created earlier in the same repair", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "a-first"));
        const failingRepo = join(tmpDir, "z-failing");
        initRepo(failingRepo);
        spawnSync("git", ["switch", "-c", "repair-conflict"], {
            cwd: failingRepo,
            stdio: "pipe",
        });
        const wsPath = getWorkspacePath(tmpDir, "repair-conflict");
        spawnSync("git", ["worktree", "add", "-b", "repair-conflict", wsPath], {
            cwd: tmpDir,
            stdio: "pipe",
        });

        expect(() => repairWorkspace(tmpDir, wsPath, "repair-conflict"))
            .toThrow("Failed to create nested worktree for z-failing");
        expect(existsSync(join(wsPath, "a-first"))).toBe(false);
        expect(existsSync(join(wsPath, "z-failing"))).toBe(false);
        expect(isValidWorktree(wsPath, tmpDir)).toBe(true);
        expect(branchExistsInRepo(join(tmpDir, "a-first"), "repair-conflict"))
            .toBe("none");
    });

    it("rolls back a side-effecting failed unified worktree add", () => {
        initRepo(tmpDir);
        failCheckouts(tmpDir);

        expect(() => createWorkspace(tmpDir, "hook-failure"))
            .toThrow("Failed to create worktree");

        const wsPath = getWorkspacePath(tmpDir, "hook-failure");
        expect(existsSync(wsPath)).toBe(false);
        expect(branchExistsInRepo(tmpDir, "hook-failure")).toBe("none");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir,
            encoding: "utf-8",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(wsPath));
    });

    it("preserves unrelated stale registrations while rolling back a missing worktree", () => {
        initRepo(tmpDir);
        const unrelated = join(dirname(tmpDir), `${basename(tmpDir)}-unrelated-stale`);
        const movedUnrelated = `${unrelated}.moved`;
        const branch = "missing-worktree-rollback";
        const wsPath = getWorkspacePath(tmpDir, branch);
        const movedWorkspace = `${wsPath}.moved`;
        spawnSync("git", ["worktree", "add", "-b", "unrelated-stale", unrelated], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        renameSync(unrelated, movedUnrelated);
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            [
                "#!/bin/sh",
                `mv "$PWD" "${movedWorkspace}"`,
                "exit 1",
                "",
            ].join("\n"),
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, branch))
            .toThrow("Failed to create worktree");

        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir,
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(unrelated)}`);
        expect(listed.stdout).not.toContain(`worktree ${gitFixturePath(wsPath)}`);
        expect(branchExistsInRepo(tmpDir, branch)).toBe("none");

        spawnSync("git", ["worktree", "remove", "--force", unrelated], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        rmSync(movedUnrelated, { recursive: true, force: true });
        rmSync(movedWorkspace, { recursive: true, force: true });
    });

    it("preserves a failed-add branch when its ref changes concurrently", () => {
        initRepo(tmpDir);
        const original = spawnSync("git", ["rev-parse", "HEAD"], {
            cwd: tmpDir,
            encoding: "utf-8",
        }).stdout.trim();
        writeFileSync(join(tmpDir, "alternate.txt"), "alternate");
        spawnSync("git", ["add", "alternate.txt"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "alternate"], { cwd: tmpDir, stdio: "pipe" });
        const alternate = spawnSync("git", ["rev-parse", "HEAD"], {
            cwd: tmpDir,
            encoding: "utf-8",
        }).stdout.trim();
        spawnSync("git", ["reset", "--hard", original], { cwd: tmpDir, stdio: "pipe" });
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            `#!/bin/sh\ngit update-ref refs/heads/hook-race ${alternate}\nexit 1\n`,
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, "hook-race"))
            .toThrow("foreign registration");

        const wsPath = getWorkspacePath(tmpDir, "hook-race");
        expect(existsSync(wsPath)).toBe(true);
        expect(branchExistsInRepo(tmpDir, "hook-race")).toBe("local");
        const preserved = spawnSync("git", ["rev-parse", "refs/heads/hook-race"], {
            cwd: tmpDir,
            encoding: "utf-8",
        });
        expect(preserved.stdout.trim()).toBe(alternate);

        rmSync(hook);
        spawnSync("git", ["worktree", "remove", "--force", wsPath], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "-D", "hook-race"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
    });

    it("rejects a successful checkout whose branch ref changes concurrently", () => {
        initRepo(tmpDir);
        const original = spawnSync("git", ["rev-parse", "HEAD"], {
            cwd: tmpDir,
            encoding: "utf-8",
        }).stdout.trim();
        writeFileSync(join(tmpDir, "alternate.txt"), "alternate");
        spawnSync("git", ["add", "alternate.txt"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "alternate"], { cwd: tmpDir, stdio: "pipe" });
        const alternate = spawnSync("git", ["rev-parse", "HEAD"], {
            cwd: tmpDir,
            encoding: "utf-8",
        }).stdout.trim();
        spawnSync("git", ["reset", "--hard", original], { cwd: tmpDir, stdio: "pipe" });
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            `#!/bin/sh\ngit update-ref refs/heads/hook-success-race ${alternate}\nexit 0\n`,
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, "hook-success-race"))
            .toThrow("foreign registration");
        const workspace = getWorkspacePath(tmpDir, "hook-success-race");
        expect(existsSync(workspace)).toBe(true);
        const preserved = spawnSync(
            "git",
            ["rev-parse", "refs/heads/hook-success-race"],
            { cwd: tmpDir, encoding: "utf-8" },
        );
        expect(preserved.stdout.trim()).toBe(alternate);

        rmSync(hook);
        spawnSync("git", ["worktree", "remove", "--force", workspace], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "-D", "hook-success-race"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
    });

    it("preserves branch tracking config changed during failed checkout", () => {
        initRepo(tmpDir);
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            [
                "#!/bin/sh",
                "git config --local branch.config-race.remote foreign-owner",
                "exit 1",
                "",
            ].join("\n"),
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, "config-race"))
            .toThrow("tracking configuration changed");
        expect(existsSync(getWorkspacePath(tmpDir, "config-race"))).toBe(false);
        expect(branchExistsInRepo(tmpDir, "config-race")).toBe("local");
        const preserved = spawnSync(
            "git",
            ["config", "--local", "--get", "branch.config-race.remote"],
            { cwd: tmpDir, encoding: "utf-8" },
        );
        expect(preserved.stdout.trim()).toBe("foreign-owner");

        rmSync(hook);
        spawnSync("git", ["branch", "-D", "config-race"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        spawnSync(
            "git",
            ["config", "--local", "--unset-all", "branch.config-race.remote"],
            { cwd: tmpDir, stdio: "pipe" },
        );
    });

    it("rejects a checkout attached to another branch at the same commit", () => {
        initRepo(tmpDir);
        spawnSync("git", ["branch", "same-oid-alternate"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/same-oid-alternate\nexit 0\n",
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, "same-oid-target"))
            .toThrow("worktree branch identity changed during checkout");
        const workspace = getWorkspacePath(tmpDir, "same-oid-target");
        expect(existsSync(workspace)).toBe(true);
        expect(detectWorktreeWorkspaceBranch(workspace)).toBe("same-oid-alternate");
        expect(branchExistsInRepo(tmpDir, "same-oid-target")).toBe("local");

        rmSync(hook);
        spawnSync("git", ["worktree", "remove", "--force", workspace], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "-D", "same-oid-target"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
    });

    it.skipIf(process.platform === "win32")(
        "reports the original registration capture error when Git stderr is empty", () => {
            initRepo(tmpDir);
            const branch = "registration-capture-diagnostic";
            const workspace = getWorkspacePath(tmpDir, branch);
            expect(() => withGitMetadataMutation(join(workspace, ".git"), workspace,
                () => createWorkspace(tmpDir, branch)))
                .toThrow("Worktree registration ownership changed before deletion");
            // Capture failure has no owned registration fence: preserve its metadata.
            expect(readFileSync(join(workspace, ".git"), "utf-8"))
                .toBe("gitdir: /ccc-test-missing-gitdir\n");
        },
    );

    it.skipIf(process.platform === "win32")("preserves a replacement path after worktree registration", () => {
        initRepo(tmpDir);
        const foreign = join(tmpDir, "foreign-destination");
        mkdirSync(foreign);
        writeFileSync(join(foreign, "marker.txt"), "preserve");
        const workspace = getWorkspacePath(tmpDir, "replacement-race");
        const movedWorkspace = `${workspace}.moved`;
        const hook = join(tmpDir, ".git", "after-checkout");
        writeFileSync(
            hook,
            [
                "#!/bin/sh",
                `mv "$PWD" "${movedWorkspace}"`,
                `ln -s "${foreign}" "$PWD"`,
                "exit 0",
                "",
            ].join("\n"),
        );
        chmodSync(hook, 0o755);

        expect(() => createWorkspace(tmpDir, "replacement-race"))
            .toThrow("Workspace path");
        expect(readFileSync(join(foreign, "marker.txt"), "utf-8")).toBe("preserve");
        expect(lstatSync(workspace).isSymbolicLink()).toBe(true);
        expect(existsSync(movedWorkspace)).toBe(true);

        rmSync(hook);
        rmSync(workspace);
        renameSync(movedWorkspace, workspace);
        spawnSync("git", ["worktree", "remove", "--force", workspace], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "-D", "replacement-race"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
    });

    it("rolls back a side-effecting failed nested repair add", () => {
        initRepo(tmpDir);
        const failingRepo = join(tmpDir, "nested-hook");
        initRepo(failingRepo);
        failCheckouts(failingRepo);
        const branch = "repair-hook-failure";
        const wsPath = getWorkspacePath(tmpDir, branch);
        const rootResult = spawnSync(
            "git",
            ["worktree", "add", "-b", branch, wsPath],
            { cwd: tmpDir, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
        );
        expect(rootResult.status).toBe(0);

        expect(() => repairWorkspace(tmpDir, wsPath, branch))
            .toThrow("Failed to create nested worktree for nested-hook");

        const nestedPath = join(wsPath, "nested-hook");
        expect(existsSync(nestedPath)).toBe(false);
        expect(branchExistsInRepo(failingRepo, branch)).toBe("none");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: failingRepo,
            encoding: "utf-8",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(nestedPath));
        expect(isValidWorktree(wsPath, tmpDir)).toBe(true);
    });

    it("skips nested repos that are already valid worktrees", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "skip-test");

        // frontend should already be a worktree in the workspace
        expect(existsSync(join(wsResult.workspacePath, "frontend"))).toBe(true);

        // Repair should skip it (already a valid worktree)
        const repaired = repairWorkspace(tmpDir, wsResult.workspacePath, "skip-test");
        const repairedNames = repaired.map((r) => r.name);
        expect(repairedNames).not.toContain("frontend");
    });

    it("leaves nested repos with content unchanged for explicit repair", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "export default {}");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        // Create workspace (top-level only, no nested worktrees yet)
        const wsPath = getWorkspacePath(tmpDir, "autofix-test");
        spawnSync("git", ["worktree", "add", wsPath, "-b", "autofix-test"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });

        // Simulate submodule checkout: copy frontend as a regular git repo (not a worktree)
        const destFrontend = join(wsPath, "frontend");
        mkdirSync(destFrontend, { recursive: true });
        // Clone the source repo to simulate a submodule checkout
        spawnSync("git", ["clone", join(tmpDir, "frontend"), destFrontend], {
            encoding: "utf-8", stdio: "pipe",
        });
        expect(existsSync(join(destFrontend, "app.ts"))).toBe(true);

        // Verify it's NOT a valid worktree (it's a clone, not a worktree)
        const gitPath = join(destFrontend, ".git");
        expect(statSync(gitPath).isDirectory()).toBe(true); // .git is a directory, not a file

        // Repair must not mutate non-empty content without explicit confirmation.
        const repaired = repairWorkspace(tmpDir, wsPath, "autofix-test");
        const repairedNames = repaired.map((r) => r.name);
        expect(repairedNames).not.toContain("frontend");

        expect(existsSync(join(destFrontend, "app.ts"))).toBe(true);
        const gitStat = lstatSync(join(destFrontend, ".git"));
        expect(gitStat.isDirectory()).toBe(true);
    });

    it("auto-fixes submodule gitlink to proper worktree", () => {
        // Setup: parent repo + nested independent repo
        initRepo(tmpDir);
        initRepo(join(tmpDir, "backend"));
        writeFileSync(join(tmpDir, "backend", "api.ts"), "export const api = true;");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "backend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add api"], { cwd: join(tmpDir, "backend"), stdio: "pipe" });

        // Create workspace (top-level worktree only)
        const wsPath = getWorkspacePath(tmpDir, "submod-fix");
        spawnSync("git", ["worktree", "add", wsPath, "-b", "submod-fix"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });

        // Simulate submodule checkout: .git FILE pointing to parent's modules
        const destBackend = join(wsPath, "backend");
        mkdirSync(destBackend, { recursive: true });
        writeFileSync(join(destBackend, "api.ts"), "export const api = true;");

        // Create fake parent modules dir and write .git gitlink
        const fakeModulesDir = join(tmpDir, ".git", "worktrees", basename(wsPath), "modules", "backend");
        mkdirSync(fakeModulesDir, { recursive: true });
        writeFileSync(join(destBackend, ".git"), `gitdir: ${fakeModulesDir}\n`);

        // Verify pre-condition: has .git file but NOT a valid worktree of backend
        expect(lstatSync(join(destBackend, ".git")).isFile()).toBe(true);
        expect(isValidWorktree(destBackend, join(tmpDir, "backend"))).toBe(false);

        // Repair must leave the invalid gitlink for the explicit repair prompt.
        const repaired = repairWorkspace(tmpDir, wsPath, "submod-fix");
        const repairedNames = repaired.map((r) => r.name);
        expect(repairedNames).not.toContain("backend");

        expect(isValidWorktree(destBackend, join(tmpDir, "backend"))).toBe(false);

        // Content should be preserved
        expect(existsSync(join(destBackend, "api.ts"))).toBe(true);
    });

    it("returns empty array for non-git-repo source", () => {
        mkdirSync(join(tmpDir, "workspace"));
        const repaired = repairWorkspace(tmpDir, join(tmpDir, "workspace"), "test");
        expect(repaired).toEqual([]);
    });

    it("returns empty array when no nested repos exist", () => {
        initRepo(tmpDir);
        const wsResult = createWorkspace(tmpDir, "no-nested");
        const repaired = repairWorkspace(tmpDir, wsResult.workspacePath, "no-nested");
        expect(repaired).toEqual([]);
    });

    it("refuses to repair a same-branch workspace not owned by the source", () => {
        initRepo(tmpDir);
        const foreignWorkspace = getWorkspacePath(tmpDir, "foreign");
        initRepo(foreignWorkspace);
        spawnSync("git", ["switch", "-c", "foreign"], {
            cwd: foreignWorkspace,
            stdio: "pipe",
        });
        const marker = join(foreignWorkspace, "foreign-content.txt");
        writeFileSync(marker, "preserve");

        expect(() => repairWorkspace(tmpDir, foreignWorkspace, "foreign"))
            .toThrow("is not owned by source repository");
        expect(readFileSync(marker, "utf-8")).toBe("preserve");
    });
});

describe("isValidWorktree", () => {
    const relativeWorktreeHelp = spawnSync("git", ["worktree", "repair", "-h"], {
        encoding: "utf-8", stdio: "pipe",
    });
    const supportsRelativeWorktrees = /--(?:\[no-\])?relative-paths/.test(
        `${relativeWorktreeHelp.stdout ?? ""}${relativeWorktreeHelp.stderr ?? ""}`,
    );
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("returns true for a valid worktree", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "valid-wt");
        // frontend should be a valid worktree of the source
        expect(isValidWorktree(
            join(wsResult.workspacePath, "frontend"),
            join(tmpDir, "frontend"),
        )).toBe(true);
    });

    it("rejects a relative backpointer that Git itself marks prunable", () => {
        initRepo(tmpDir);
        const result = createWorkspace(tmpDir, "relative-root-backpointer");
        const marker = join(result.workspacePath, "keep-me.txt");
        writeFileSync(marker, "uncommitted\n");
        const gitFile = join(result.workspacePath, ".git");
        const gitDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        writeFileSync(join(gitDirectory, "gitdir"),
            `${relative(gitDirectory, join(tmpDir, "missing-worktree", ".git"))}\n`);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(listed.status, listed.stderr).toBe(0);
        expect(listed.stdout).toContain("prunable");

        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .toThrow("is not owned by source repository");
        expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
    });

    it.skipIf(!supportsRelativeWorktrees)(
        "accepts a relative backpointer created by a Git version that supports it", () => {
            initRepo(tmpDir);
            const result = createWorkspace(tmpDir, "supported-relative-root");
            const marker = join(result.workspacePath, "keep-me.txt");
            writeFileSync(marker, "uncommitted\n");
            const repaired = spawnSync("git", [
                "worktree", "repair", "--relative-paths", result.workspacePath,
            ], { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" });
            expect(repaired.status, repaired.stderr).toBe(0);
            const gitFile = join(result.workspacePath, ".git");
            const gitDirectory = resolve(
                result.workspacePath,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
            );
            expect(readFileSync(join(gitDirectory, "gitdir"), "utf-8").trim())
                .not.toMatch(/^[/\\]|^[A-Za-z]:/);
            expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .not.toThrow();
            expect(detectWorktreeWorkspaceBranch(result.workspacePath))
                .toBe("supported-relative-root");
            expect(() => assertWorkspaceBranch(
                result.workspacePath, "supported-relative-root", spawnSync, tmpDir,
            )).not.toThrow();
            expect(() => getWorktreeGitMounts(result.workspacePath, true))
                .not.toThrow();
            expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
        },
    );

    it.skipIf(process.platform !== "win32")("accepts an alternate Windows case for a live backpointer", (context) => {
        initRepo(tmpDir);
        const result = createWorkspace(tmpDir, "case-root-backpointer");
        const gitFile = join(result.workspacePath, ".git");
        const gitDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        const name = basename(result.workspacePath);
        const alternateName = name.toUpperCase();
        expect(alternateName).not.toBe(name);
        const alternateGitFile = join(dirname(result.workspacePath), alternateName, ".git");
        if (!existsSync(alternateGitFile)) context.skip();
        expect(statSync(alternateGitFile).ino).toBe(statSync(gitFile).ino);
        // Git strips the literal '/.git' suffix before registry comparison.
        // Preserve its administrative slash format while varying only case.
        writeFileSync(join(gitDirectory, "gitdir"),
            `${portableWorktreeBackpointer(alternateGitFile)}\n`);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir, encoding: "utf-8", stdio: "pipe",
        });
        expect(listed.status, listed.stderr).toBe(0);
        expect(listed.stdout).not.toContain("prunable");
        expect(listed.stdout).toContain(
            `worktree ${portableWorktreeBackpointer(dirname(alternateGitFile))}\n`,
        );

        let ownershipFailure: string | undefined;
        expect(isValidWorktree(result.workspacePath, tmpDir,
            (reason) => { ownershipFailure = reason; }), ownershipFailure).toBe(true);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .not.toThrow();
        expect(detectWorktreeWorkspaceBranch(result.workspacePath))
            .toBe("case-root-backpointer");
        expect(() => assertWorkspaceBranch(
            result.workspacePath, "case-root-backpointer", spawnSync, tmpDir,
        )).not.toThrow();
    });

    it.skipIf(process.platform !== "win32")(
        "creates and recovers ownership through real Windows short and expanded paths", (context) => {
            const expandedParent = realpathSync.native(tmpDir);
            const short = spawnSync("cmd.exe", ["/d", "/c",
                'for %I in ("%CCC_SHORT_PATH_FIXTURE%") do @echo %~sI',
            ], {
                encoding: "utf-8", stdio: "pipe", windowsVerbatimArguments: true,
                env: { ...process.env, CCC_SHORT_PATH_FIXTURE: expandedParent },
            });
            expect(short.status, short.stderr).toBe(0);
            const shortParent = short.stdout.trim();
            // Filesystems with 8.3 names disabled cannot provide this native fixture.
            if (shortParent.toLowerCase() === expandedParent.toLowerCase()) context.skip();
            expect(realpathSync.native(shortParent)).toBe(expandedParent);
            expect(shortParent).toMatch(/~[0-9]/);
            const source = join(shortParent, "source");
            const expandedSource = join(expandedParent, "source");
            initRepo(source);
            const branch = "short-path-root";
            const result = createWorkspace(source, branch);
            const workspace = getWorkspacePath(expandedSource, branch);
            const gitFile = join(workspace, ".git");
            const management = resolve(workspace,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""));
            writeFileSync(join(workspace, "keep-me.txt"), "uncommitted\n");
            writeFileSync(join(workspace, "init.txt"), "tracked modification\n");
            expect(isValidWorktree(result.workspacePath, source)).toBe(true);
            expect(() => assertWorkspaceRootOwnership(workspace, expandedSource)).not.toThrow();
            expect(() => assertWorkspaceBranch(workspace, branch, spawnSync, expandedSource))
                .not.toThrow();
            rmSync(management, { recursive: true });
            expect(repairWorkspaceRootOwnership(result.workspacePath, source, branch,
                { confirmedMissingRegistration: true })).toBe(true);
            expect(() => assertWorkspaceRootOwnership(workspace, expandedSource)).not.toThrow();
            const rebuiltManagement = resolve(workspace,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""));
            rmSync(rebuiltManagement, { recursive: true });
            const alternateCase = join(dirname(workspace), basename(workspace).toUpperCase());
            const observedAlias = existsSync(alternateCase) ? alternateCase : workspace;
            expect(repairWorkspaceRootOwnership(observedAlias, expandedSource, branch,
                { confirmedMissingRegistration: true })).toBe(true);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, source)).not.toThrow();
            expect(readFileSync(join(workspace, "keep-me.txt"), "utf-8")).toBe("uncommitted\n");
            expect(readFileSync(join(workspace, "init.txt"), "utf-8")).toBe("tracked modification\n");
        },
    );

    it.skipIf(process.platform !== "win32")(
        "rejects Windows junction and hardlink aliases in a live backpointer", () => {
            initRepo(tmpDir);
            const result = createWorkspace(tmpDir, "direct-windows-backpointer");
            const gitFile = join(result.workspacePath, ".git");
            const management = resolve(result.workspacePath,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""));
            const marker = join(result.workspacePath, "keep-me.txt");
            writeFileSync(marker, "uncommitted\n");
            writeFileSync(join(result.workspacePath, "init.txt"), "tracked modification\n");
            const alias = join(tmpDir, "junction-alias");
            symlinkSync(result.workspacePath, alias, "junction");
            writeFileSync(join(management, "gitdir"), `${join(alias, ".git")}\n`);
            expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir)).toThrow();
            const hardlink = join(result.workspacePath, "hardlink.git");
            linkSync(gitFile, hardlink);
            expect(lstatSync(hardlink).ino).toBe(lstatSync(gitFile).ino);
            writeFileSync(join(management, "gitdir"), `${hardlink}\n`);
            expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir)).toThrow();
            expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
            expect(readFileSync(join(result.workspacePath, "init.txt"), "utf-8"))
                .toBe("tracked modification\n");
        },
    );

    it("explains how to inspect a foreign root without changing it", () => {
        const sourceRepo = join(tmpDir, "source");
        const foreignRepo = join(tmpDir, "foreign");
        initRepo(sourceRepo);
        initRepo(foreignRepo);
        const workspace = getWorkspacePath(sourceRepo, "foreign-message");
        const foreign = createWorkspace(foreignRepo, "foreign-message");
        renameSync(foreign.workspacePath, workspace);
        const gitFile = join(workspace, ".git");
        const before = readFileSync(gitFile, "utf-8");

        expect(() => assertWorkspaceRootOwnership(workspace, sourceRepo))
            .toThrow(`Workspace ${JSON.stringify(workspace)} is not owned by source repository`);
        expect(() => assertWorkspaceRootOwnership(workspace, sourceRepo))
            .toThrow("worktree list --porcelain");
        expect(readFileSync(gitFile, "utf-8")).toBe(before);
    });

    it("explains missing root registration without promising git worktree repair", () => {
        initRepo(tmpDir);
        const branch = "missing-root-registration-message";
        const result = createWorkspace(tmpDir, branch);
        const marker = join(result.workspacePath, "keep-me.txt");
        writeFileSync(marker, "uncommitted\n");
        const gitFile = join(result.workspacePath, ".git");
        const gitFileContent = readFileSync(gitFile, "utf-8");
        const managementDirectory = resolve(
            result.workspacePath,
            gitFileContent.trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });

        expect(repairWorkspaceRootOwnership(result.workspacePath, tmpDir, branch))
            .toBe(false);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .toThrow("Git worktree management entry is missing");
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .toThrow("will verify whether this Git registration can be recreated in place");
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .toThrow(MissingWorkspaceRootRegistrationError);
        expect(readFileSync(gitFile, "utf-8")).toBe(gitFileContent);
        expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
    });

    it("recreates missing root registration after explicit confirmation without changing files", () => {
        initRepo(tmpDir);
        const branch = "confirmed-root-registration";
        const result = createWorkspace(tmpDir, branch);
        const marker = join(result.workspacePath, "uncommitted-marker.txt");
        const ignoredMarker = join(result.workspacePath, "ignored-marker.log");
        writeFileSync(join(result.workspacePath, ".gitignore"), "ignored-marker.log\n");
        writeFileSync(ignoredMarker, "also preserve me\n");
        writeFileSync(marker, "preserve me\n");
        writeFileSync(join(result.workspacePath, "init.txt"), "modified\n");
        const gitFile = join(result.workspacePath, ".git");
        const oldGitLink = readFileSync(gitFile, "utf-8");
        const missingManagementDirectory = resolve(
            result.workspacePath,
            oldGitLink.trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(missingManagementDirectory, { recursive: true });

        expect(repairWorkspaceRootOwnership(result.workspacePath, tmpDir, branch))
            .toBe(false);
        let recoveryFailure: string | undefined;
        const repaired = repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
            {
                confirmedMissingRegistration: true,
                reportFailure: (reason) => { recoveryFailure = reason; },
            },
        );
        expect(repaired, recoveryFailure).toBe(true);
        expect(recoveryFailure).toBeUndefined();
        const rebuiltManagement = resolve(result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""));
        // Git sanitizes a leading dot to a dash in administrative entry names.
        expect(basename(rebuiltManagement)).toMatch(/^[.-]ccc-register-[0-9a-f]{12}-[0-9a-f]{32}$/);
        // A second lost registration must accept this workspace's bound name.
        rmSync(rebuiltManagement, { recursive: true });
        expect(canRecreateMissingWorkspaceRootRegistration(result.workspacePath, tmpDir, branch))
            .toBe(true);
        expect(repairWorkspaceRootOwnership(result.workspacePath, tmpDir, branch, {
            confirmedMissingRegistration: true,
            reportFailure: (reason) => { recoveryFailure = reason; },
        }), recoveryFailure).toBe(true);
        const secondManagement = resolve(result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""));
        expect(secondManagement).not.toBe(rebuiltManagement);
        expect(basename(secondManagement).match(/ccc-register-([0-9a-f]{12})-/)?.[1])
            .toBe(basename(rebuiltManagement).match(/ccc-register-([0-9a-f]{12})-/)?.[1]);

        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .not.toThrow();
        expect(readFileSync(marker, "utf-8")).toBe("preserve me\n");
        expect(readFileSync(ignoredMarker, "utf-8")).toBe("also preserve me\n");
        expect(spawnSync("git", ["check-ignore", "ignored-marker.log"], {
            cwd: result.workspacePath,
            stdio: "pipe",
        }).status).toBe(0);
        expect(readFileSync(join(result.workspacePath, "init.txt"), "utf-8"))
            .toBe("modified\n");
        const status = spawnSync("git", ["status", "--short"], {
            cwd: result.workspacePath,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(status.status, status.stderr).toBe(0);
        expect(status.stdout).toContain(" M init.txt");
        expect(status.stdout).toContain("?? uncommitted-marker.txt");
        expect(spawnSync("git", ["diff", "--cached", "--quiet"], {
            cwd: result.workspacePath,
            stdio: "pipe",
        }).status).toBe(0);
    });

    it("refuses a missing registration name bound to another workspace", () => {
        initRepo(tmpDir);
        const owner = createWorkspace(tmpDir, "digest-owner");
        const target = createWorkspace(tmpDir, "digest-target");
        const gitDirectory = (workspace: string): string => resolve(workspace,
            readFileSync(join(workspace, ".git"), "utf-8").trim().replace(/^gitdir:\s*/, ""));
        rmSync(gitDirectory(owner.workspacePath), { recursive: true });
        expect(repairWorkspaceRootOwnership(owner.workspacePath, tmpDir, "digest-owner", {
            confirmedMissingRegistration: true,
        })).toBe(true);
        const ownerManagement = gitDirectory(owner.workspacePath);
        rmSync(ownerManagement, { recursive: true });
        rmSync(gitDirectory(target.workspacePath), { recursive: true });
        const targetGitFile = join(target.workspacePath, ".git");
        const forgedLink = `gitdir: ${relative(target.workspacePath, ownerManagement)}\n`;
        writeFileSync(targetGitFile, forgedLink);
        writeFileSync(join(target.workspacePath, "init.txt"), "modified\n");
        writeFileSync(join(target.workspacePath, "keep-me.txt"), "untracked\n");
        expect(canRecreateMissingWorkspaceRootRegistration(target.workspacePath, tmpDir, "digest-target"))
            .toBe(false);
        expect(repairWorkspaceRootOwnership(target.workspacePath, tmpDir, "digest-target", {
            confirmedMissingRegistration: true,
        })).toBe(false);
        expect(readFileSync(targetGitFile, "utf-8")).toBe(forgedLink);
        expect(readFileSync(join(target.workspacePath, "init.txt"), "utf-8")).toBe("modified\n");
        expect(readFileSync(join(target.workspacePath, "keep-me.txt"), "utf-8")).toBe("untracked\n");
        expect(existsSync(ownerManagement)).toBe(false);
    });

    it("recreates a missing root registration through the confirmed CLI prompt", () => {
        initRepo(tmpDir);
        const branch = "confirmed-cli-root-registration";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        const marker = join(result.workspacePath, "untracked-marker.txt");
        writeFileSync(marker, "keep me\n");
        writeFileSync(join(result.workspacePath, "init.txt"), "modified\n");
        rmSync(managementDirectory, { recursive: true });
        const cliEnvironment = { ...process.env };
        delete cliEnvironment.VITEST;

        const cli = spawnSync(process.execPath, [
            "--import", import.meta.resolve("tsx"),
            resolve("src/index.ts"),
            `@${branch}`, "profile", "list",
        ], {
            cwd: tmpDir,
            input: "y\n",
            env: cliEnvironment,
            encoding: "utf-8",
            stdio: "pipe",
            timeout: 120000,
        });
        const output = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
        expect(cli.status, output).toBe(0);
        expect(output).toContain("Recreated Git worktree registration:");
        expect(output).toContain("Using existing workspace:");
        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
        expect(readFileSync(marker, "utf-8")).toBe("keep me\n");
        expect(readFileSync(join(result.workspacePath, "init.txt"), "utf-8"))
            .toBe("modified\n");
        const restoredManagementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        expect(readFileSync(join(restoredManagementDirectory, "gitdir"), "utf-8"))
            .toBe(`${portableWorktreeBackpointer(gitFile)}\n`);
        const status = spawnSync("git", ["status", "--short"], {
            cwd: result.workspacePath,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(status.status, status.stderr).toBe(0);
        expect(status.stdout).toContain(" M init.txt");
        expect(status.stdout).toContain("?? untracked-marker.txt");
    });

    it("refuses a workspace Git link replaced while confirmation is pending", () => {
        initRepo(tmpDir);
        const branch = "changed-while-confirming";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const originalContent = readFileSync(gitFile, "utf-8");
        const missingManagementDirectory = resolve(
            result.workspacePath,
            originalContent.trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(missingManagementDirectory, { recursive: true });
        let preflightFence: (() => void) | undefined;
        expect(canRecreateMissingWorkspaceRootRegistration(
            result.workspacePath,
            tmpDir,
            branch,
            (assertUnchanged) => { preflightFence = assertUnchanged; },
        )).toBe(true);
        expect(preflightFence).toBeDefined();
        renameSync(gitFile, `${gitFile}.before-prompt`);
        writeFileSync(gitFile, originalContent);
        let failure: string | undefined;

        expect(repairWorkspaceRootOwnership(result.workspacePath, tmpDir, branch, {
            confirmedMissingRegistration: true,
            preflightFence,
            reportFailure: (reason) => { failure = reason; },
        })).toBe(false);
        expect(failure).toContain("changed while awaiting confirmation");
        expect(existsSync(missingManagementDirectory)).toBe(false);
        expect(readFileSync(gitFile, "utf-8")).toBe(originalContent);
    });

    it.skipIf(process.platform !== "win32")(
        "does not call an alternate-case foreign path a missing source registration", (context) => {
            initRepo(tmpDir);
            const branch = "case-sensitive-registration-message";
            const result = createWorkspace(tmpDir, branch);
            const gitFile = join(result.workspacePath, ".git");
            const gitFileContent = readFileSync(gitFile, "utf-8");
            const managementDirectory = resolve(
                result.workspacePath,
                gitFileContent.trim().replace(/^gitdir:\s*/, ""),
            );
            const sourceManagementRoot = dirname(managementDirectory);
            const alternateParent = join(dirname(sourceManagementRoot),
                basename(sourceManagementRoot).toUpperCase());
            if (existsSync(alternateParent)) context.skip();
            writeFileSync(gitFile, `gitdir: ${join(alternateParent, basename(managementDirectory))}\n`);

            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .toThrow("Inspect Git's registration");
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .not.toThrow("Git worktree management entry is missing");
        },
    );

    it.skipIf(process.platform !== "win32")(
        "does not recreate a root registration under an unobserved alternate-case parent", (context) => {
            initRepo(tmpDir);
            const nestedSource = join(tmpDir, "nested");
            initRepo(nestedSource);
            const branch = "case-sensitive-root-recovery";
            const result = createWorkspace(tmpDir, branch);
            const gitFile = join(result.workspacePath, ".git");
            const originalGitLink = readFileSync(gitFile, "utf-8");
            const managementDirectory = resolve(
                result.workspacePath,
                originalGitLink.trim().replace(/^gitdir:\s*/, ""),
            );
            const managementRoot = dirname(managementDirectory);
            const alternateParent = join(dirname(managementRoot),
                basename(managementRoot).toUpperCase());
            if (existsSync(alternateParent)) context.skip();
            const marker = join(result.workspacePath, "keep-me.txt");
            writeFileSync(marker, "uncommitted\n");
            rmSync(managementDirectory, { recursive: true });
            const alternateGitLink = `gitdir: ${join(alternateParent, basename(managementDirectory))}\n`;
            writeFileSync(gitFile, alternateGitLink);

            expect(repairWorkspaceRootOwnership(result.workspacePath, tmpDir, branch))
                .toBe(false);
            expect(readFileSync(gitFile, "utf-8")).toBe(alternateGitLink);
            expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
        },
    );

    it.skipIf(process.platform !== "win32")(
        "does not recreate through an alternate-case symlink root", (context) => {
            initRepo(tmpDir);
            const branch = "alternate-symlink-root";
            const result = createWorkspace(tmpDir, branch);
            const gitFile = join(result.workspacePath, ".git");
            const originalGitLink = readFileSync(gitFile, "utf-8");
            const managementDirectory = resolve(
                result.workspacePath,
                originalGitLink.trim().replace(/^gitdir:\s*/, ""),
            );
            const managementRoot = dirname(managementDirectory);
            const alternateParent = join(
                dirname(managementRoot),
                basename(managementRoot).toUpperCase(),
            );
            if (existsSync(alternateParent)) context.skip();
            rmSync(managementDirectory, { recursive: true });
            try {
                symlinkSync(managementRoot, alternateParent, "junction");
            } catch {
                context.skip();
            }
            writeFileSync(
                gitFile,
                `gitdir: ${join(alternateParent, basename(managementDirectory))}\n`,
            );

            expect(canRecreateMissingWorkspaceRootRegistration(
                result.workspacePath,
                tmpDir,
                branch,
            )).toBe(false);
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toBe(false);
            expect(lstatSync(alternateParent).isSymbolicLink()).toBe(true);
        },
    );

    it.skipIf(process.platform === "win32")(
        "does not recreate a root registration through a symlinked management root", () => {
            initRepo(tmpDir);
            const branch = "symlinked-management-root";
            const result = createWorkspace(tmpDir, branch);
            const marker = join(result.workspacePath, "keep-me.txt");
            writeFileSync(marker, "uncommitted\n");
            const gitFile = join(result.workspacePath, ".git");
            const managementDirectory = resolve(
                result.workspacePath,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
            );
            const managementAlias = join(tmpDir, "management-alias");
            rmSync(managementDirectory, { recursive: true });
            symlinkSync(dirname(managementDirectory), managementAlias, "dir");
            writeFileSync(
                gitFile,
                `gitdir: ${join(managementAlias, basename(managementDirectory))}\n`,
            );

            expect(canRecreateMissingWorkspaceRootRegistration(
                result.workspacePath,
                tmpDir,
                branch,
            )).toBe(false);
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toBe(false);
            expect(lstatSync(managementAlias).isSymbolicLink()).toBe(true);
            expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
        },
    );

    it.skipIf(process.platform === "win32")(
        "does not recreate through a symlinked canonical worktrees directory", () => {
            initRepo(tmpDir);
            const branch = "symlinked-canonical-management-root";
            const result = createWorkspace(tmpDir, branch);
            const marker = join(result.workspacePath, "keep-me.txt");
            writeFileSync(marker, "uncommitted\n");
            const gitFile = join(result.workspacePath, ".git");
            const managementDirectory = resolve(
                result.workspacePath,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
            );
            const managementRoot = dirname(managementDirectory);
            const externalManagementRoot = join(tmpDir, "external-worktrees");
            rmSync(managementDirectory, { recursive: true });
            rmSync(managementRoot, { recursive: true });
            mkdirSync(externalManagementRoot);
            symlinkSync(externalManagementRoot, managementRoot, "dir");

            expect(canRecreateMissingWorkspaceRootRegistration(
                result.workspacePath,
                tmpDir,
                branch,
            )).toBe(false);
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toBe(false);
            expect(readdirSync(externalManagementRoot)).toEqual([]);
            expect(readFileSync(marker, "utf-8")).toBe("uncommitted\n");
        },
    );

    it("ignores inherited selectors for an unrelated repository during ownership checks", () => {
        initRepo(tmpDir);
        const branch = "selector-owned-root";
        const result = createWorkspace(tmpDir, branch);
        const foreign = join(tmpdir(), `ccc-foreign-selector-${randomUUID()}`);
        initRepo(foreign);
        const previous = {
            GIT_DIR: process.env.GIT_DIR,
            GIT_WORK_TREE: process.env.GIT_WORK_TREE,
            GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
            GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
        };
        process.env.GIT_DIR = join(foreign, ".git");
        process.env.GIT_WORK_TREE = foreign;
        process.env.GIT_COMMON_DIR = join(foreign, ".git");
        process.env.GIT_INDEX_FILE = join(foreign, ".git", "index");
        try {
            expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
            )).toBe(false);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .not.toThrow();
        } finally {
            for (const [name, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
            rmSync(foreign, { recursive: true, force: true });
        }
    });

    it("repairs a stale backpointer for an owned existing workspace", () => {
        initRepo(tmpDir);
        const branch = "repair-root-owner";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        writeFileSync(
            join(managementDirectory, "gitdir"),
            `${join(dirname(result.workspacePath), "moved-workspace", ".git")}\n`,
        );

        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
        )).toBe(true);
        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
        expect(readFileSync(join(managementDirectory, "gitdir"), "utf-8"))
            .toBe(`${portableWorktreeBackpointer(gitFile)}\n`);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .not.toThrow();
    });

    it("does not hijack a registration whose backpointer still owns a live worktree", () => {
        initRepo(tmpDir);
        const branch = "live-registration-owner";
        expect(spawnSync("git", ["branch", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const legitimate = join(tmpDir, `.ccc-legitimate-${randomUUID()}`);
        expect(spawnSync("git", [
            "worktree",
            "add",
            "--force",
            legitimate,
            branch,
        ], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const workspace = getWorkspacePath(tmpDir, branch);
        mkdirSync(workspace);
        const legitimateGitFile = readFileSync(join(legitimate, ".git"), "utf-8");
        writeFileSync(join(workspace, ".git"), legitimateGitFile);
        const managementDirectory = resolve(
            legitimate,
            legitimateGitFile.trim().replace(/^gitdir:\s*/, ""),
        );
        const managementGitdir = join(managementDirectory, "gitdir");
        const before = readFileSync(managementGitdir, "utf-8");

        expect(repairWorkspaceRootOwnership(workspace, tmpDir, branch)).toBe(false);
        expect(readFileSync(managementGitdir, "utf-8")).toBe(before);
        expect(isValidWorktree(legitimate, tmpDir)).toBe(true);
    });

    it("recreates missing root management metadata without changing workspace files", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const branch = "recreate-root-owner";
        const result = createWorkspace(tmpDir, branch);
        const marker = join(result.workspacePath, "uncommitted-marker.txt");
        writeFileSync(marker, "preserve me\n");
        writeFileSync(join(result.workspacePath, "init.txt"), "modified\n");
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });

        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
        )).toBe(false);
        expect(canRecreateMissingWorkspaceRootRegistration(
            result.workspacePath,
            tmpDir,
            branch,
        )).toBe(true);
        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
            { confirmedMissingRegistration: true },
        )).toBe(true);
        expect(readFileSync(marker, "utf-8")).toBe("preserve me\n");
        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
        const repairedGitLink = readFileSync(gitFile, "utf-8").trim();
        expect(repairedGitLink).toMatch(/^gitdir: \.\./);
        expect(repairedGitLink).not.toMatch(/[A-Za-z]:[\\/]|^gitdir: \//);
        const status = spawnSync("git", ["status", "--short"], {
            cwd: result.workspacePath,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(status.status, status.stderr).toBe(0);
        expect(status.stdout).toContain("uncommitted-marker.txt");
        expect(status.stdout).toContain(" M init.txt");
        expect(status.stdout).not.toContain("D  init.txt");
        expect(spawnSync("git", ["diff", "--cached", "--quiet"], {
            cwd: result.workspacePath,
            stdio: "pipe",
        }).status).toBe(0);
        const worktrees = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(worktrees.status, worktrees.stderr).toBe(0);
        expect(worktrees.stdout).toContain(`worktree ${gitFixturePath(result.workspacePath)}`);
        expect(worktrees.stdout).not.toContain("prunable");
    });

    it("refuses to recover missing root metadata when the branch is live in the source worktree", () => {
        initRepo(tmpDir);
        const branch = "source-branch-conflict";
        const result = createWorkspace(tmpDir, branch);
        const existingTemporaryEntries = new Set(readdirSync(dirname(result.workspacePath)));
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });
        expect(spawnSync("git", ["switch", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);

        expect(() => canRecreateMissingWorkspaceRootRegistration(
            result.workspacePath,
            tmpDir,
            branch,
        )).toThrow("refusing unsafe shared-branch worktree");
        expect(readFileSync(gitFile, "utf-8")).toContain("gitdir:");
        expect(readdirSync(dirname(result.workspacePath)).some((entry) => (
            !existingTemporaryEntries.has(entry) && /^\.ccc-register-[0-9a-f]{12}-[0-9a-f]{32}$/.test(entry)
        ))).toBe(false);
    });

    it("rejects an existing root worktree that force-shares a live branch", () => {
        initRepo(tmpDir);
        const branch = "duplicate-live-branch";
        expect(spawnSync("git", ["switch", "-c", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const workspace = getWorkspacePath(tmpDir, branch);
        expect(spawnSync("git", [
            "worktree",
            "add",
            "--force",
            "--no-checkout",
            workspace,
            branch,
        ], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);

        expect(isValidWorktree(workspace, tmpDir)).toBe(true);
        expect(() => assertWorkspaceRootOwnership(workspace, tmpDir))
            .toThrow("refusing unsafe shared-branch worktree");
    });

    // Native Win32 filenames cannot represent these rows. Exact hostile metadata bytes
    // remain covered by unreachableRecordedGitPath above; ordinary branch conflicts run everywhere.
    it.skipIf(process.platform === "win32").each([
        "competing\nworktree",
        "competing-worktree\n",
        "competing-worktree ",
    ])("rejects a shared branch whose live competing worktree path is %j", (directoryName) => {
        initRepo(tmpDir);
        const branch = "newline-live-branch";
        expect(spawnSync("git", ["branch", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const competing = join(tmpDir, directoryName);
        expect(spawnSync("git", [
            "worktree",
            "add",
            "--no-checkout",
            competing,
            branch,
        ], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const workspace = getWorkspacePath(tmpDir, branch);
        expect(spawnSync("git", [
            "worktree",
            "add",
            "--force",
            "--no-checkout",
            workspace,
            branch,
        ], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);

        expect(() => assertWorkspaceRootOwnership(workspace, tmpDir))
            .toThrow("refusing unsafe shared-branch worktree");
    });

    it.skipIf(process.platform === "win32")("ignores inherited Git execution overrides during shared-branch validation", () => {
        initRepo(tmpDir);
        const branch = "isolated-live-branch";
        expect(spawnSync("git", ["switch", "-c", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const workspace = getWorkspacePath(tmpDir, branch);
        expect(spawnSync("git", [
            "worktree",
            "add",
            "--force",
            "--no-checkout",
            workspace,
            branch,
        ], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const fakeExecPath = join(tmpDir, "fake-git-exec");
        mkdirSync(fakeExecPath);
        const fakeWorktree = join(fakeExecPath, "git-worktree");
        writeFileSync(fakeWorktree, "#!/bin/sh\nexit 0\n");
        chmodSync(fakeWorktree, 0o755);
        const previousGitExecPath = process.env.GIT_EXEC_PATH;
        process.env.GIT_EXEC_PATH = fakeExecPath;
        try {
            expect(() => assertWorkspaceRootOwnership(workspace, tmpDir))
                .toThrow("refusing unsafe shared-branch worktree");
        } finally {
            if (previousGitExecPath === undefined) delete process.env.GIT_EXEC_PATH;
            else process.env.GIT_EXEC_PATH = previousGitExecPath;
        }
    });

    it.skipIf(process.platform === "win32")("fails closed when the workspace branch changes during registry inspection", () => {
        initRepo(tmpDir);
        const branch = "registry-race-branch";
        const replacement = "registry-race-replacement";
        const result = createWorkspace(tmpDir, branch);
        expect(spawnSync("git", ["branch", replacement], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        const managementHead = join(managementDirectory, "HEAD");
        const originalHead = readFileSync(managementHead, "utf-8");
        const wrapperDirectory = join(tmpDir, "registry-race-wrapper");
        mkdirSync(wrapperDirectory);
        const wrapper = join(wrapperDirectory, "git");
        const realGit = spawnSync("sh", ["-c", "command -v git"], {
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout.trim();
        writeFileSync(wrapper, [
            "#!/bin/sh",
            "[ \"$2\" = core.fsmonitor=false ] && shift 4",
            "if [ \"$1\" = worktree ] && [ \"$2\" = list ] && [ \"$4\" = -z ]; then",
            "  printf 'ref: refs/heads/%s\\n' \"$CCC_TEST_REPLACEMENT\" > \"$CCC_TEST_HEAD\"",
            "fi",
            "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "",
        ].join("\n"));
        chmodSync(wrapper, 0o755);
        const previousPath = process.env.PATH;
        process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
        process.env.CCC_TEST_REAL_GIT = realGit;
        process.env.CCC_TEST_HEAD = managementHead;
        process.env.CCC_TEST_REPLACEMENT = replacement;
        try {
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .toThrow("Workspace branch changed during ownership validation");
        } finally {
            writeFileSync(managementHead, originalHead);
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
            delete process.env.CCC_TEST_REAL_GIT;
            delete process.env.CCC_TEST_HEAD;
            delete process.env.CCC_TEST_REPLACEMENT;
        }
    });

    it.skipIf(process.platform === "win32")("fails closed when detached HEAD becomes a branch during validation", () => {
        initRepo(tmpDir);
        const branch = "detached-race-branch";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        const managementHead = join(managementDirectory, "HEAD");
        const originalHead = readFileSync(managementHead, "utf-8");
        const oid = spawnSync("git", ["rev-parse", "HEAD"], {
            cwd: result.workspacePath,
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout.trim();
        writeFileSync(managementHead, `${oid}\n`);
        const wrapperDirectory = join(tmpDir, "detached-race-wrapper");
        mkdirSync(wrapperDirectory);
        const wrapper = join(wrapperDirectory, "git");
        const marker = join(wrapperDirectory, "mutated");
        const realGit = spawnSync("sh", ["-c", "command -v git"], {
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout.trim();
        writeFileSync(wrapper, [
            "#!/bin/sh",
            "[ \"$2\" = core.fsmonitor=false ] && shift 4",
            "if [ \"$1\" = symbolic-ref ] && [ ! -e \"$CCC_TEST_MARKER\" ]; then",
            "  \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "  status=$?",
            "  printf 'ref: refs/heads/%s\\n' \"$CCC_TEST_BRANCH\" > \"$CCC_TEST_HEAD\"",
            "  : > \"$CCC_TEST_MARKER\"",
            "  exit $status",
            "fi",
            "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "",
        ].join("\n"));
        chmodSync(wrapper, 0o755);
        const previousPath = process.env.PATH;
        process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
        process.env.CCC_TEST_REAL_GIT = realGit;
        process.env.CCC_TEST_HEAD = managementHead;
        process.env.CCC_TEST_MARKER = marker;
        process.env.CCC_TEST_BRANCH = branch;
        try {
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .toThrow("Workspace branch changed during ownership validation");
        } finally {
            writeFileSync(managementHead, originalHead);
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
            delete process.env.CCC_TEST_REAL_GIT;
            delete process.env.CCC_TEST_HEAD;
            delete process.env.CCC_TEST_MARKER;
            delete process.env.CCC_TEST_BRANCH;
        }
    });

    it("recreates missing root metadata when Git assigned a numeric management suffix", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const branch = "numeric-root-owner";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        const suffixedManagementDirectory = `${managementDirectory}1`;
        writeFileSync(
            gitFile,
            `gitdir: ${relative(result.workspacePath, suffixedManagementDirectory)}\n`,
        );
        rmSync(managementDirectory, { recursive: true });

        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
            { confirmedMissingRegistration: true },
        )).toBe(true);
        expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(true);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .not.toThrow();
    });

    it("recreates missing root metadata when the source is a linked worktree", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const linkedSource = createWorkspace(tmpDir, "linked-source-owner");
        const branch = "linked-source-target";
        const result = createWorkspace(linkedSource.workspacePath, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });

        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            linkedSource.workspacePath,
            branch,
            { confirmedMissingRegistration: true },
        )).toBe(true);
        expect(isValidWorktree(
            result.workspacePath,
            linkedSource.workspacePath,
        )).toBe(true);
    });

    it("does not mutate an inherited external Git index during root recovery", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const branch = "external-index-owner";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });
        const externalIndex = join(tmpdir(), `ccc-external-index-${randomUUID()}`);
        const externalContent = Buffer.from("preserve external index\n");
        writeFileSync(externalIndex, externalContent);
        const previousIndex = process.env.GIT_INDEX_FILE;
        process.env.GIT_INDEX_FILE = externalIndex;
        try {
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toBe(true);
        } finally {
            if (previousIndex === undefined) delete process.env.GIT_INDEX_FILE;
            else process.env.GIT_INDEX_FILE = previousIndex;
        }
        expect(readFileSync(externalIndex)).toEqual(externalContent);
        rmSync(externalIndex);
    });

    it("does not recreate missing root metadata without source-owned nested evidence", () => {
        initRepo(tmpDir);
        const branch = "forged-missing-owner";
        expect(spawnSync("git", ["branch", branch], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const workspace = getWorkspacePath(tmpDir, branch);
        mkdirSync(workspace);
        writeFileSync(join(workspace, "preserve.txt"), "foreign\n");
        writeFileSync(
            join(workspace, ".git"),
            `gitdir: ${relative(
                workspace,
                join(tmpDir, ".git", "worktrees", basename(workspace)),
            )}\n`,
        );

        expect(repairWorkspaceRootOwnership(workspace, tmpDir, branch)).toBe(false);
        expect(readFileSync(join(workspace, "preserve.txt"), "utf-8"))
            .toBe("foreign\n");
        expect(() => assertWorkspaceRootOwnership(workspace, tmpDir))
            .toThrow("is not owned by source repository");
    });

    it("does not use a different-branch nested worktree as root ownership evidence", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const branch = "wrong-nested-owner";
        const result = createWorkspace(tmpDir, branch);
        expect(spawnSync("git", ["switch", "-c", "unrelated-nested-branch"], {
            cwd: join(result.workspacePath, "nested"),
            stdio: "pipe",
        }).status).toBe(0);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });

        expect(repairWorkspaceRootOwnership(
            result.workspacePath,
            tmpDir,
            branch,
        )).toBe(false);
        expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
            .toThrow("is not owned by source repository");
    });

    it.skipIf(process.platform === "win32")("removes temporary registration when root metadata rewrite fails", () => {
        initRepo(tmpDir);
        const branch = "rollback-root-owner";
        const result = createWorkspace(tmpDir, branch);
        const existingTemporaryEntries = new Set(readdirSync(dirname(result.workspacePath)));
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });
        const before = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir,
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout;
        chmodSync(result.workspacePath, 0o555);
        try {
            expect(repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toBe(false);
        } finally {
            chmodSync(result.workspacePath, 0o755);
        }
        const after = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: tmpDir,
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout;
        expect(after).toBe(before);
        expect(readdirSync(dirname(result.workspacePath)).some((entry) => (
            !existingTemporaryEntries.has(entry) && /^\.ccc-register-[0-9a-f]{12}-[0-9a-f]{32}$/.test(entry)
        ))).toBe(false);
    });

    it.skipIf(process.platform === "win32")(
        "rolls back a temporary registration when git add reports failure after creating it", () => {
            initRepo(tmpDir);
            const branch = "failed-add-root-owner";
            const result = createWorkspace(tmpDir, branch);
            const existingTemporaryEntries = new Set(readdirSync(dirname(result.workspacePath)));
            const gitFile = join(result.workspacePath, ".git");
            const managementDirectory = resolve(
                result.workspacePath,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
            );
            rmSync(managementDirectory, { recursive: true });
            const before = spawnSync("git", ["worktree", "list", "--porcelain"], {
                cwd: tmpDir,
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout;

            const wrapperDirectory = join(tmpdir(), `ccc-git-wrapper-${randomUUID()}`);
            const wrapper = join(wrapperDirectory, "git");
            mkdirSync(wrapperDirectory);
            const realGit = spawnSync("sh", ["-c", "command -v git"], {
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout.trim();
            writeFileSync(wrapper, [
                "#!/bin/sh",
                "[ \"$2\" = core.fsmonitor=false ] && shift 4",
                "if [ \"$1\" = worktree ] && [ \"$2\" = add ]; then",
                "  \"$CCC_TEST_REAL_GIT\" \"$@\" || exit $?",
                "  exit 1",
                "fi",
                "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
                "",
            ].join("\n"));
            chmodSync(wrapper, 0o755);
            const previousPath = process.env.PATH;
            process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
            process.env.CCC_TEST_REAL_GIT = realGit;
            let recoveryFailure: string | undefined;
            try {
                expect(repairWorkspaceRootOwnership(
                    result.workspacePath,
                    tmpDir,
                    branch,
                    {
                        confirmedMissingRegistration: true,
                        reportFailure: (reason) => { recoveryFailure = reason; },
                    },
                )).toBe(false);
                expect(recoveryFailure).toContain("git worktree add failed");
                const cliEnvironment = { ...process.env };
                delete cliEnvironment.VITEST;
                const cli = spawnSync(process.execPath, [
                    "--import", import.meta.resolve("tsx"),
                    resolve("src/index.ts"),
                    "codex", `@${branch}`, "resume",
                ], {
                    cwd: tmpDir,
                    input: "y\n",
                    env: cliEnvironment,
                    encoding: "utf-8",
                    stdio: "pipe",
                    timeout: 120000,
                });
                const cliOutput = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
                expect(cli.status, cliOutput).toBe(1);
                expect(cliOutput).toContain("Recreate the missing Git worktree registration now?");
                expect(cliOutput).toContain("Reason: git worktree add failed");
                expect(cliOutput).toContain("Workspace files were left unchanged");
            } finally {
                if (previousPath === undefined) delete process.env.PATH;
                else process.env.PATH = previousPath;
                delete process.env.CCC_TEST_REAL_GIT;
                rmSync(wrapperDirectory, { recursive: true, force: true });
            }

            const after = spawnSync("git", ["worktree", "list", "--porcelain"], {
                cwd: tmpDir,
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout;
            expect(after).toBe(before);
            expect(readdirSync(dirname(result.workspacePath)).some((entry) => (
                !existingTemporaryEntries.has(entry) && /^\.ccc-register-[0-9a-f]{12}-[0-9a-f]{32}$/.test(entry)
            ))).toBe(false);
        },
    );

    it.skipIf(process.platform === "win32" || !supportsRelativeWorktrees)(
        "rolls back a relative temporary registration after a later validation failure", () => {
            initRepo(tmpDir);
            expect(spawnSync("git", ["config", "worktree.useRelativePaths", "true"], {
                cwd: tmpDir,
                stdio: "pipe",
            }).status).toBe(0);
            const branch = "relative-rollback-root-owner";
            const result = createWorkspace(tmpDir, branch);
            const existingTemporaryEntries = new Set(readdirSync(dirname(result.workspacePath)));
            const gitFile = join(result.workspacePath, ".git");
            const originalGitFile = readFileSync(gitFile, "utf-8");
            const managementDirectory = resolve(
                result.workspacePath,
                originalGitFile.trim().replace(/^gitdir:\s*/, ""),
            );
            rmSync(managementDirectory, { recursive: true });
            const before = spawnSync("git", ["worktree", "list", "--porcelain"], {
                cwd: tmpDir,
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout;

            const wrapperDirectory = join(tmpdir(), `ccc-git-wrapper-${randomUUID()}`);
            const wrapper = join(wrapperDirectory, "git");
            mkdirSync(wrapperDirectory);
            const realGit = spawnSync("sh", ["-c", "command -v git"], {
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout.trim();
            writeFileSync(wrapper, [
                "#!/bin/sh",
                "[ \"$2\" = core.fsmonitor=false ] && shift 4",
                "if [ \"$1\" = read-tree ]; then",
                "  \"$CCC_TEST_REAL_GIT\" \"$@\"",
                "  status=$?",
                "  printf 'changed during recovery\\n' > \"$CCC_TEST_GIT_FILE\"",
                "  exit $status",
                "fi",
                "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
                "",
            ].join("\n"));
            chmodSync(wrapper, 0o755);
            const previousPath = process.env.PATH;
            process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
            process.env.CCC_TEST_REAL_GIT = realGit;
            process.env.CCC_TEST_GIT_FILE = gitFile;
            try {
                expect(repairWorkspaceRootOwnership(
                    result.workspacePath,
                    tmpDir,
                    branch,
                    { confirmedMissingRegistration: true },
                )).toBe(false);
            } finally {
                writeFileSync(gitFile, originalGitFile);
                if (previousPath === undefined) delete process.env.PATH;
                else process.env.PATH = previousPath;
                delete process.env.CCC_TEST_REAL_GIT;
                delete process.env.CCC_TEST_GIT_FILE;
                rmSync(wrapperDirectory, { recursive: true, force: true });
            }

            const after = spawnSync("git", ["worktree", "list", "--porcelain"], {
                cwd: tmpDir,
                encoding: "utf-8",
                stdio: "pipe",
            }).stdout;
            expect(after).toBe(before);
            expect(readdirSync(dirname(result.workspacePath)).some((entry) => (
                !existingTemporaryEntries.has(entry) && /^\.ccc-register-[0-9a-f]{12}-[0-9a-f]{32}$/.test(entry)
            ))).toBe(false);
        },
    );

    it.skipIf(process.platform === "win32")("reports an explicit error when temporary registration rollback fails", () => {
        initRepo(tmpDir);
        const nestedSource = join(tmpDir, "nested");
        initRepo(nestedSource);
        expect(spawnSync("git", ["add", "nested"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        expect(spawnSync("git", ["commit", "-m", "track nested repository"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
        const branch = "rollback-failure-owner";
        const result = createWorkspace(tmpDir, branch);
        const gitFile = join(result.workspacePath, ".git");
        const managementDirectory = resolve(
            result.workspacePath,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        rmSync(managementDirectory, { recursive: true });

        const wrapperDirectory = join(tmpdir(), `ccc-git-wrapper-${randomUUID()}`);
        const wrapper = join(wrapperDirectory, "git");
        mkdirSync(wrapperDirectory);
        const realGit = spawnSync("sh", ["-c", "command -v git"], {
            encoding: "utf-8",
            stdio: "pipe",
        }).stdout.trim();
        const managementRoot = join(tmpDir, ".git", "worktrees");
        writeFileSync(wrapper, [
            "#!/bin/sh",
            "[ \"$2\" = core.fsmonitor=false ] && shift 4",
            "if [ \"$1\" = read-tree ]; then",
            "  \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "  status=$?",
            "  chmod 0555 \"$CCC_TEST_WORKSPACE\" \"$CCC_TEST_MANAGEMENT_ROOT\"",
            "  exit $status",
            "fi",
            "exec \"$CCC_TEST_REAL_GIT\" \"$@\"",
            "",
        ].join("\n"));
        chmodSync(wrapper, 0o755);
        const previousPath = process.env.PATH;
        process.env.PATH = `${wrapperDirectory}${delimiter}${previousPath ?? ""}`;
        process.env.CCC_TEST_REAL_GIT = realGit;
        process.env.CCC_TEST_WORKSPACE = result.workspacePath;
        process.env.CCC_TEST_MANAGEMENT_ROOT = managementRoot;
        try {
            expect(() => repairWorkspaceRootOwnership(
                result.workspacePath,
                tmpDir,
                branch,
                { confirmedMissingRegistration: true },
            )).toThrow("Workspace root registration recovery rollback failed");
        } finally {
            chmodSync(result.workspacePath, 0o755);
            chmodSync(managementRoot, 0o755);
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
            delete process.env.CCC_TEST_REAL_GIT;
            delete process.env.CCC_TEST_WORKSPACE;
            delete process.env.CCC_TEST_MANAGEMENT_ROOT;
            rmSync(wrapperDirectory, { recursive: true, force: true });
        }
        expect(spawnSync("git", ["worktree", "prune", "--expire", "now"], {
            cwd: tmpDir,
            stdio: "pipe",
        }).status).toBe(0);
    });

    it("does not repair a workspace whose management entry belongs to another repository", () => {
        const sourceRepo = join(tmpDir, "source");
        const foreignRepo = join(tmpDir, "foreign");
        initRepo(sourceRepo);
        initRepo(foreignRepo);
        const branch = "foreign-root-owner";
        const expectedWorkspace = getWorkspacePath(sourceRepo, branch);
        const foreignWorkspace = getWorkspacePath(foreignRepo, branch);
        const foreign = createWorkspace(foreignRepo, branch);
        renameSync(foreignWorkspace, expectedWorkspace);

        expect(repairWorkspaceRootOwnership(
            expectedWorkspace,
            sourceRepo,
            branch,
        )).toBe(false);
        expect(isValidWorktree(expectedWorkspace, sourceRepo)).toBe(false);
        expect(() => assertWorkspaceRootOwnership(expectedWorkspace, sourceRepo))
            .toThrow("is not owned by source repository");

        renameSync(expectedWorkspace, foreign.workspacePath);
        spawnSync("git", ["worktree", "repair", foreign.workspacePath], {
            cwd: foreignRepo,
            stdio: "pipe",
        });
    });

    it("returns false for directory without .git", () => {
        const dir = join(tmpDir, "no-git");
        mkdirSync(dir);
        writeFileSync(join(dir, "file.txt"), "hello");
        expect(isValidWorktree(dir, tmpDir)).toBe(false);
    });

    it("returns false for regular git repo (not a worktree)", () => {
        initRepo(join(tmpDir, "regular-repo"));
        expect(isValidWorktree(join(tmpDir, "regular-repo"), tmpDir)).toBe(false);
    });

    it("rejects a forged gitlink that reuses another worktree registration", () => {
        const sourceRepo = join(tmpDir, "source-forged");
        const realWorktree = join(tmpDir, "real-worktree");
        const forgedWorktree = join(tmpDir, "forged-worktree");
        initRepo(sourceRepo);
        spawnSync("git", ["worktree", "add", "-b", "forged-test", realWorktree], {
            cwd: sourceRepo,
            stdio: "pipe",
        });
        mkdirSync(forgedWorktree);
        writeFileSync(
            join(forgedWorktree, ".git"),
            readFileSync(join(realWorktree, ".git"), "utf-8"),
        );

        expect(isValidWorktree(realWorktree, sourceRepo)).toBe(true);
        expect(isValidWorktree(forgedWorktree, sourceRepo)).toBe(false);
    });

    it("reports the failed ownership invariant for a mismatched backpointer", () => {
        const sourceRepo = join(tmpDir, "source-backpointer-diagnostic");
        const realWorktree = join(tmpDir, "backpointer-diagnostic-worktree");
        initRepo(sourceRepo);
        expect(spawnSync("git", ["worktree", "add", "-b", "backpointer-diagnostic", realWorktree], {
            cwd: sourceRepo,
            stdio: "pipe",
        }).status).toBe(0);
        const gitFile = join(realWorktree, ".git");
        const managementDirectory = resolve(
            realWorktree,
            readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
        );
        writeFileSync(join(managementDirectory, "gitdir"), `${join(sourceRepo, ".git")}\n`);
        let failure: string | undefined;

        expect(isValidWorktree(realWorktree, sourceRepo,
            (reason) => { failure = reason; })).toBe(false);
        expect(failure).toBe("management backpointer does not name the workspace .git file");
    });

    it.skipIf(process.platform === "win32")(
        "rejects a management backpointer routed through a symlink alias",
        () => {
            const sourceRepo = join(tmpDir, "source-backpointer-alias");
            const realWorktree = join(tmpDir, "backpointer-alias-worktree");
            initRepo(sourceRepo);
            expect(spawnSync("git", ["worktree", "add", "-b", "backpointer-alias", realWorktree], {
                cwd: sourceRepo,
                stdio: "pipe",
            }).status).toBe(0);
            const gitFile = join(realWorktree, ".git");
            const managementDirectory = resolve(
                realWorktree,
                readFileSync(gitFile, "utf-8").trim().replace(/^gitdir:\s*/, ""),
            );
            const alias = join(realWorktree, ".git-alias");
            symlinkSync(gitFile, alias);
            writeFileSync(join(managementDirectory, "gitdir"), `${alias}\n`);

            expect(isValidWorktree(realWorktree, sourceRepo)).toBe(false);
        },
    );

    it.skipIf(process.platform === "win32")("rejects a symlink alias to a valid worktree", () => {
        const sourceRepo = join(tmpDir, "source-alias");
        const realWorktree = join(tmpDir, "real-alias-worktree");
        const aliasWorktree = join(tmpDir, "alias-worktree");
        initRepo(sourceRepo);
        spawnSync("git", ["worktree", "add", "-b", "alias-test", realWorktree], {
            cwd: sourceRepo,
            stdio: "pipe",
        });
        symlinkSync(realWorktree, aliasWorktree, "dir");

        expect(isValidWorktree(realWorktree, sourceRepo)).toBe(true);
        expect(isValidWorktree(aliasWorktree, sourceRepo)).toBe(false);
    });

    it.skipIf(process.platform === "win32")(
        "rejects a Git link routed through a symlinked management root",
        () => {
            initRepo(tmpDir);
            const branch = "management-root-alias";
            const result = createWorkspace(tmpDir, branch);
            const gitFile = join(result.workspacePath, ".git");
            const originalContent = readFileSync(gitFile, "utf-8");
            const managementDirectory = resolve(
                result.workspacePath,
                originalContent.trim().replace(/^gitdir:\s*/, ""),
            );
            const aliasRoot = join(dirname(dirname(managementDirectory)), "alias");
            symlinkSync(dirname(managementDirectory), aliasRoot, "dir");
            writeFileSync(gitFile, `gitdir: ${join(aliasRoot, basename(managementDirectory))}\n`);

            expect(isValidWorktree(result.workspacePath, tmpDir)).toBe(false);
            expect(() => assertWorkspaceRootOwnership(result.workspacePath, tmpDir))
                .toThrow("is not owned by source repository");
            expect(readFileSync(gitFile, "utf-8")).toContain(aliasRoot);
        },
    );

    it.skipIf(process.platform === "win32")("rejects symlinked worktree management metadata", () => {
        const sourceRepo = join(tmpDir, "source-symlinked");
        const realWorktree = join(tmpDir, "symlinked-worktree");
        initRepo(sourceRepo);
        spawnSync("git", ["worktree", "add", "-b", "symlinked-test", realWorktree], {
            cwd: sourceRepo,
            stdio: "pipe",
        });
        const gitFile = readFileSync(join(realWorktree, ".git"), "utf-8");
        const gitDir = gitFile.trim().replace(/^gitdir:\s*/, "");
        const movedGitDir = `${gitDir}.real`;
        renameSync(gitDir, movedGitDir);
        symlinkSync(movedGitDir, gitDir, "dir");

        expect(isValidWorktree(realWorktree, sourceRepo)).toBe(false);
    });

    it("returns false for non-existent directory", () => {
        expect(isValidWorktree(join(tmpDir, "nope"), tmpDir)).toBe(false);
    });

    it("returns true for valid worktree when source repo is a submodule (gitlink .git file)", () => {
        // Setup: parent repo with a submodule-like nested repo
        const parentGitDir = join(tmpDir, "parent", ".git");
        mkdirSync(parentGitDir, { recursive: true });

        // The "source" nested repo has .git as a FILE (submodule gitlink)
        // pointing to the parent's modules directory — this is how git submodules work
        const sourceRepo = join(tmpDir, "parent", "backend");
        const modulesDir = join(parentGitDir, "modules", "backend");
        mkdirSync(sourceRepo, { recursive: true });
        // Initialize a real git repo inside modules dir (the actual git storage)
        spawnSync("git", ["init", "--bare", modulesDir], { stdio: "pipe" });
        // Source .git is a gitlink file → parent's modules
        writeFileSync(join(sourceRepo, ".git"), `gitdir: ${modulesDir}\n`);
        // Make git recognize this as a valid repo
        spawnSync("git", ["config", "core.bare", "false"], { cwd: sourceRepo, stdio: "pipe" });
        spawnSync("git", ["-c", "user.name=test", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init"], { cwd: sourceRepo, stdio: "pipe" });

        // Create a worktree from this submodule source
        const wtDest = join(tmpDir, "ws", "backend");
        spawnSync("git", ["worktree", "add", "-b", "feat", wtDest], { cwd: sourceRepo, stdio: "pipe" });

        // The worktree .git file should point to modules/backend/worktrees/backend
        // isValidWorktree must return TRUE — it's a valid worktree of the source
        expect(existsSync(join(wtDest, ".git"))).toBe(true);
        expect(isValidWorktree(wtDest, sourceRepo)).toBe(true);
    });

    it("returns false for submodule gitlink (points to parent modules, not source worktrees)", () => {
        // Setup: source repo (what we'd want a worktree of)
        initRepo(join(tmpDir, "backend"));

        // Simulate a submodule checkout: directory with .git file pointing
        // to parent's modules dir (not backend's worktrees dir)
        const fakeSubmodule = join(tmpDir, "ws", "backend");
        mkdirSync(fakeSubmodule, { recursive: true });
        writeFileSync(join(fakeSubmodule, "server.ts"), "export default {}");

        // Create the parent .git/modules/backend directory to make the gitdir valid
        const parentModules = join(tmpDir, "parent-repo", ".git", "worktrees", "ws", "modules", "backend");
        mkdirSync(parentModules, { recursive: true });

        // .git file points to parent's modules, NOT to backend's .git/worktrees/
        writeFileSync(
            join(fakeSubmodule, ".git"),
            `gitdir: ${parentModules}\n`,
        );

        // isValidWorktree should reject this — it points to parent's modules, not backend's worktrees
        expect(isValidWorktree(fakeSubmodule, join(tmpDir, "backend"))).toBe(false);
    });
});

describe("detectBrokenWorktrees", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("detects directory with content that is not a valid worktree", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "broken-detect");

        // Simulate broken state: remove the worktree and put loose files
        spawnSync("git", ["worktree", "remove", "--force",
            join(wsResult.workspacePath, "frontend")], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });
        mkdirSync(join(wsResult.workspacePath, "frontend"));
        writeFileSync(join(wsResult.workspacePath, "frontend", "dirty.ts"), "dirty");

        const broken = detectBrokenWorktrees(tmpDir, wsResult.workspacePath);
        expect(broken).toHaveLength(1);
        expect(broken[0].name).toBe("frontend");
    });

    it("returns empty for valid worktrees", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "all-good");

        const broken = detectBrokenWorktrees(tmpDir, wsResult.workspacePath);
        expect(broken).toHaveLength(0);
    });

    it("does not detect or fix ignored repositories", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/private/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const nestedRepo = join(tmpDir, "services", "private", "api");
        initRepo(nestedRepo);
        const wsResult = createWorkspace(tmpDir, "deep-broken");
        const nestedWorktree = join(
            wsResult.workspacePath,
            "services",
            "private",
            "api",
        );
        const broken = detectBrokenWorktrees(tmpDir, wsResult.workspacePath);

        expect(broken).toEqual([]);
        const fixed = fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "services/private/api",
            "deep-broken",
            true,
        );
        expect(fixed).toBeNull();
        expect(existsSync(nestedWorktree)).toBe(false);
        expect(branchExistsInRepo(nestedRepo, "deep-broken")).toBe("none");
    });

    it("returns empty for non-git-repo source", () => {
        mkdirSync(join(tmpDir, "ws"));
        expect(detectBrokenWorktrees(tmpDir, join(tmpDir, "ws"))).toEqual([]);
    });
});

describe("fixBrokenWorktree", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("requires explicit confirmation before touching workspace content", () => {
        initRepo(tmpDir);
        const wsResult = createWorkspace(tmpDir, "confirmation");
        const marker = join(wsResult.workspacePath, "preserve.txt");
        writeFileSync(marker, "preserve");

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "confirmation",
        )).toThrow("Explicit confirmation");
        expect(readFileSync(marker, "utf-8")).toBe("preserve");
    });

    it("backs up content, creates worktree, restores content", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "original");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        const wsResult = createWorkspace(tmpDir, "fix-broken");

        // Simulate broken state: remove worktree, put custom content
        spawnSync("git", ["worktree", "remove", "--force",
            join(wsResult.workspacePath, "frontend")], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });
        mkdirSync(join(wsResult.workspacePath, "frontend"));
        writeFileSync(join(wsResult.workspacePath, "frontend", "wip.ts"), "work in progress");

        const result = fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "fix-broken", true);

        expect(result).not.toBeNull();
        expect(result!.name).toBe("frontend");

        // Original repo file should be in worktree (from git)
        expect(existsSync(join(wsResult.workspacePath, "frontend", "app.ts"))).toBe(true);

        // Backed up file should be restored
        expect(existsSync(join(wsResult.workspacePath, "frontend", "wip.ts"))).toBe(true);
        expect(readFileSync(join(wsResult.workspacePath, "frontend", "wip.ts"), "utf-8")).toBe("work in progress");

        // Backup should be cleaned up
        expect(existsSync(wsResult.workspacePath + ".ccc-backup")).toBe(false);
    });

    // The operator has already said yes to the repair by this point. A file that exists on
    // both sides with different bytes is the one thing the repair cannot decide for them, so
    // it has to hand back every such path at once -- being told about one, fixing it, and
    // re-running only to be told about the next is the loop this replaces.
    it("reports every conflicting file at once and changes nothing", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        const committed = { "one.json": "branch one", "two.json": "branch two", "same.txt": "identical" };
        for (const [name, content] of Object.entries(committed)) {
            writeFileSync(join(tmpDir, "frontend", name), content);
        }
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add files"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        const wsResult = createWorkspace(tmpDir, "conflict");
        spawnSync("git", ["worktree", "remove", "--force", join(wsResult.workspacePath, "frontend")], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });
        const checkout = join(wsResult.workspacePath, "frontend");
        mkdirSync(checkout);
        writeFileSync(join(checkout, "one.json"), "local one");
        writeFileSync(join(checkout, "two.json"), "local two");
        // Identical on both sides, so not a conflict -- and neither is a file only we have.
        writeFileSync(join(checkout, "same.txt"), "identical");
        writeFileSync(join(checkout, "wip.ts"), "work in progress");

        let raised: unknown;
        try {
            fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "conflict", true);
        } catch (error) {
            raised = error;
        }

        expect(raised).toBeInstanceOf(WorktreeContentConflictError);
        const conflicts = (raised as WorktreeContentConflictError).conflicts;
        expect([...conflicts].sort()).toEqual([join(checkout, "one.json"), join(checkout, "two.json")]);

        // Rolled all the way back: the operator's content is exactly as they left it.
        expect(readFileSync(join(checkout, "one.json"), "utf-8")).toBe("local one");
        expect(readFileSync(join(checkout, "two.json"), "utf-8")).toBe("local two");
        expect(readFileSync(join(checkout, "wip.ts"), "utf-8")).toBe("work in progress");
        expect(existsSync(join(checkout, ".git"))).toBe(false);
    });

    it("repairs after the conflicting versions are set aside, losing neither side", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        mkdirSync(join(tmpDir, "frontend", "nested"), { recursive: true });
        writeFileSync(join(tmpDir, "frontend", "nested", "message.json"), "branch version");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add message"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        const wsResult = createWorkspace(tmpDir, "set-aside");
        spawnSync("git", ["worktree", "remove", "--force", join(wsResult.workspacePath, "frontend")], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });
        const checkout = join(wsResult.workspacePath, "frontend");
        mkdirSync(join(checkout, "nested"), { recursive: true });
        writeFileSync(join(checkout, "nested", "message.json"), "local version");

        let conflicts: readonly string[] = [];
        try {
            fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "set-aside", true);
        } catch (error) {
            conflicts = (error as WorktreeContentConflictError).conflicts;
        }
        expect(conflicts).toEqual([join(checkout, "nested", "message.json")]);

        const preserved = setAsideConflictingContent(checkout, conflicts, () => new Date(0));

        // Moved, never deleted: the local version is the only copy not already in Git.
        expect(readFileSync(join(preserved, "nested", "message.json"), "utf-8")).toBe("local version");
        expect(existsSync(join(checkout, "nested", "message.json"))).toBe(false);

        const result = fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "set-aside", true);
        expect(result).not.toBeNull();
        expect(readFileSync(join(checkout, "nested", "message.json"), "utf-8")).toBe("branch version");
        expect(readFileSync(join(preserved, "nested", "message.json"), "utf-8")).toBe("local version");
    });

    it("refuses to set aside a path outside the checkout", () => {
        const checkout = join(tmpDir, "checkout");
        mkdirSync(checkout, { recursive: true });
        writeFileSync(join(tmpDir, "outside.txt"), "outside");

        expect(() => setAsideConflictingContent(checkout, [join(tmpDir, "outside.txt")]))
            .toThrow("Refusing to set aside a path outside the worktree");
        expect(existsSync(join(tmpDir, "outside.txt"))).toBe(true);
    });

    it("repairs a broken worktree without merging an ignored pnpm dependency tree", () => {
        initRepo(tmpDir);
        const repoName = "front\u202eend";
        const nestedRepo = join(tmpDir, repoName);
        initRepo(nestedRepo);
        writeFileSync(join(nestedRepo, ".gitignore"), "node_modules/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: nestedRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore dependencies"], { cwd: nestedRepo, stdio: "pipe" });
        const wsResult = createWorkspace(tmpDir, "pnpm-links");
        const destination = join(wsResult.workspacePath, repoName);
        spawnSync("git", ["worktree", "remove", "--force", destination], {
            cwd: nestedRepo,
            stdio: "pipe",
        });
        mkdirSync(destination, { recursive: true });
        writeFileSync(join(destination, "wip.ts"), "preserve me");
        const dependencyTarget = join(destination, "node_modules", ".pnpm", "native-target");
        const dependencyLinkParts = [
            "node_modules",
            ".pnpm",
            "@ast-grep+napi@0.40.5",
            "node_modules",
            "@ast-grep",
            "napi-linux-x64-gnu",
        ] as const;
        const dependencyLink = join(destination, ...dependencyLinkParts);
        mkdirSync(dependencyTarget, { recursive: true });
        writeFileSync(join(dependencyTarget, "binding.node"), "generated");
        mkdirSync(dirname(dependencyLink), { recursive: true });
        symlinkSync(
            dependencyTarget,
            dependencyLink,
            process.platform === "win32" ? "junction" : "dir",
        );
        expect(lstatSync(dependencyLink).isSymbolicLink()).toBe(true);
        let notice = "";
        vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
            notice += String(chunk);
            return true;
        }) as typeof process.stderr.write);
        let cleanupAttempts = 0;

        const result = fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            repoName,
            "pnpm-links",
            true,
            {
                removeMergedBackup: (path) => {
                    cleanupAttempts += 1;
                    expect(existsSync(join(path, ...dependencyLinkParts))).toBe(false);
                    rmSync(path, { recursive: true, force: true });
                },
            },
        );

        expect(result).not.toBeNull();
        expect(isValidWorktree(destination, nestedRepo)).toBe(true);
        expect(readFileSync(join(destination, "wip.ts"), "utf-8")).toBe("preserve me");
        expect(existsSync(join(destination, "node_modules"))).toBe(false);
        expect(notice).toContain("without ignored generated dependency trees");
        expect(notice).toContain("node_modules");
        expect(notice).toContain("package-manager install");
        expect(notice).toContain("\\u202e");
        expect(notice).not.toContain(repoName);
        expect(cleanupAttempts).toBe(1);
    });

    it("still refuses an unignored dependency symlink and restores the broken content", () => {
        initRepo(tmpDir);
        const nestedRepo = join(tmpDir, "frontend");
        initRepo(nestedRepo);
        const wsResult = createWorkspace(tmpDir, "unignored-link");
        const destination = join(wsResult.workspacePath, "frontend");
        spawnSync("git", ["worktree", "remove", "--force", destination], {
            cwd: nestedRepo,
            stdio: "pipe",
        });
        const dependencyTarget = join(destination, "node_modules", "target");
        const dependencyLink = join(destination, "node_modules", "linked-package");
        mkdirSync(dependencyTarget, { recursive: true });
        writeFileSync(join(dependencyTarget, "index.js"), "user-controlled");
        symlinkSync(
            dependencyTarget,
            dependencyLink,
            process.platform === "win32" ? "junction" : "dir",
        );

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "unignored-link",
            true,
        )).toThrow("Workspace content contains a symbolic link");

        expect(isValidWorktree(destination, nestedRepo)).toBe(false);
        expect(lstatSync(dependencyLink).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(dependencyTarget, "index.js"), "utf-8"))
            .toBe("user-controlled");
    });

    it("uses the repaired worktree ignore rules instead of inherited Git selectors", () => {
        initRepo(tmpDir);
        const nestedRepo = join(tmpDir, "frontend");
        initRepo(nestedRepo);
        const foreignRepo = join(tmpdir(), `ccc-foreign-ignore-${randomUUID()}`);
        initRepo(foreignRepo);
        writeFileSync(join(foreignRepo, ".gitignore"), "node_modules/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: foreignRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "foreign ignore"], {
            cwd: foreignRepo,
            stdio: "pipe",
        });
        spawnSync("git", ["branch", "selector-ignore"], {
            cwd: foreignRepo,
            stdio: "pipe",
        });
        const wsResult = createWorkspace(tmpDir, "selector-ignore");
        const destination = join(wsResult.workspacePath, "frontend");
        spawnSync("git", ["worktree", "remove", "--force", destination], {
            cwd: nestedRepo,
            stdio: "pipe",
        });
        mkdirSync(join(destination, "node_modules"), { recursive: true });
        writeFileSync(join(destination, "node_modules", "keep.txt"), "not ignored here");
        const previous = {
            GIT_DIR: process.env.GIT_DIR,
            GIT_WORK_TREE: process.env.GIT_WORK_TREE,
            GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
            GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
        };
        process.env.GIT_DIR = join(foreignRepo, ".git");
        process.env.GIT_WORK_TREE = foreignRepo;
        process.env.GIT_COMMON_DIR = join(foreignRepo, ".git");
        process.env.GIT_INDEX_FILE = join(foreignRepo, ".git", "index");
        try {
            expect(fixBrokenWorktree(
                tmpDir,
                wsResult.workspacePath,
                "frontend",
                "selector-ignore",
                true,
            )).not.toBeNull();
            expect(readFileSync(
                join(destination, "node_modules", "keep.txt"),
                "utf-8",
            )).toBe("not ignored here");
        } finally {
            for (const [name, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
            rmSync(foreignRepo, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === "win32")(
        "does not reinterpret a literal POSIX backslash when checking ignored dependencies",
        () => {
            initRepo(tmpDir);
            const nestedRepo = join(tmpDir, "frontend");
            initRepo(nestedRepo);
            writeFileSync(join(nestedRepo, ".gitignore"), "cache/linux/node_modules/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: nestedRepo, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore a different dependency path"], {
                cwd: nestedRepo,
                stdio: "pipe",
            });
            const wsResult = createWorkspace(tmpDir, "literal-backslash");
            const destination = join(wsResult.workspacePath, "frontend");
            spawnSync("git", ["worktree", "remove", "--force", destination], {
                cwd: nestedRepo,
                stdio: "pipe",
            });
            const literalBackslashDependency = join(
                destination,
                "cache\\linux",
                "node_modules",
            );
            mkdirSync(literalBackslashDependency, { recursive: true });
            writeFileSync(join(literalBackslashDependency, "keep.txt"), "distinct path");

            expect(fixBrokenWorktree(
                tmpDir,
                wsResult.workspacePath,
                "frontend",
                "literal-backslash",
                true,
            )).not.toBeNull();
            expect(readFileSync(
                join(literalBackslashDependency, "keep.txt"),
                "utf-8",
            )).toBe("distinct path");
        },
    );

    it("returns null for non-existent repo name", () => {
        initRepo(tmpDir);
        const wsResult = createWorkspace(tmpDir, "no-repo");
        const result = fixBrokenWorktree(tmpDir, wsResult.workspacePath, "nonexistent", "no-repo", true);
        expect(result).toBeNull();
    });

    it("restores backup if worktree creation fails", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "fail-fix");

        // Simulate broken state
        spawnSync("git", ["worktree", "remove", "--force",
            join(wsResult.workspacePath, "frontend")], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });
        mkdirSync(join(wsResult.workspacePath, "frontend"));
        writeFileSync(join(wsResult.workspacePath, "frontend", "precious.ts"), "don't lose me");

        // Make worktree creation fail by checking out the same branch in the source
        spawnSync("git", ["checkout", "fail-fix"], {
            cwd: join(tmpDir, "frontend"), stdio: "pipe",
        });

        // fail-fix branch is now checked out in source, so worktree add should fail
        const result = fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "fail-fix", true);

        // Should fail gracefully
        expect(result).toBeNull();

        // Content should be restored (not lost)
        expect(existsSync(join(wsResult.workspacePath, "frontend", "precious.ts"))).toBe(true);
        expect(readFileSync(join(wsResult.workspacePath, "frontend", "precious.ts"), "utf-8")).toBe("don't lose me");
    });

    // The same failure with a NESTED repository name. `dirname(destPath)` is the workspace root
    // only when the name has no slash, and every rollback was pinned against the workspace root,
    // so for `services/catchy-api` the identity check could not pass — the rollback threw before
    // restoring and the content stayed in the quarantine directory. Reported from a real host:
    // answering the repair prompt lost the submodule, every time.
    it("restores content when a nested-name worktree fails to be recreated", () => {
        const own = realpathSync(mkdtempSync(join(tmpdir(), "ccc-own-")));
        const tmpDir = join(own, "repo");
        mkdirSync(tmpDir);
        const origin = join(dirname(tmpDir), `${basename(tmpDir)}-nested-origin`);
        try {
            initRepo(tmpDir);
            initRepo(origin);
            writeFileSync(join(origin, "api.txt"), "api");
            spawnSync("git", ["add", "api.txt"], { cwd: origin, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "add api"], { cwd: origin, stdio: "pipe" });
            const added = spawnSync("git", [
                "-c", "protocol.file.allow=always",
                "submodule", "add", origin, "services/catchy-api",
            ], { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" });
            expect(added.status, added.stderr).toBe(0);
            spawnSync("git", ["commit", "-am", "add api submodule"], { cwd: tmpDir, stdio: "pipe" });

            const previous = process.env.GIT_ALLOW_PROTOCOL;
            process.env.GIT_ALLOW_PROTOCOL = "file";
            try {
                const wsResult = createWorkspace(tmpDir, "fail-nested");
                // The quarantine lies beside the workspace. Here that folder belongs to this test alone.
                const quarantineBase = dirname(wsResult.workspacePath);
                const source = join(tmpDir, "services", "catchy-api");
                const dest = join(wsResult.workspacePath, "services", "catchy-api");
                spawnSync("git", ["worktree", "remove", "--force", dest], { cwd: source, stdio: "pipe" });
                mkdirSync(dest, { recursive: true });
                writeFileSync(join(dest, "precious.ts"), "don't lose me");

                // Same forced failure as the flat-name test above: the branch is checked out in
                // the source, so `git worktree add` cannot take it.
                spawnSync("git", ["checkout", "fail-nested"], { cwd: source, stdio: "pipe" });

                const result = fixBrokenWorktree(
                    tmpDir, wsResult.workspacePath, "services/catchy-api", "fail-nested", true,
                );

                expect(result).toBeNull();
                expect(existsSync(join(dest, "precious.ts")), "content must come back out of quarantine").toBe(true);
                expect(readFileSync(join(dest, "precious.ts"), "utf-8")).toBe("don't lose me");
                // And this call must not leave a quarantine directory of its own behind — that
                // is where the operator's submodule was found sitting after each failed repair.
                const leftovers = readdirSync(quarantineBase)
                    .filter((entry) => entry.startsWith(".ccc-worktree-quarantine-"))
                    .map((entry) => `${entry}: ${JSON.stringify(readdirSync(join(quarantineBase, entry)))}`);
                expect(leftovers, "the quarantine directory must not survive the rollback").toEqual([]);
            } finally {
                if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
                else process.env.GIT_ALLOW_PROTOCOL = previous;
            }
        } finally {
            rmSync(origin, { recursive: true, force: true });
            rmSync(own, { recursive: true, force: true });
        }
    });
    it("repairs its stale registration without pruning unrelated worktrees", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "original");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });

        const wsResult = createWorkspace(tmpDir, "stale-wt");

        // frontend is now a worktree on branch "stale-wt"
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        expect(isValidWorktree(wsFrontend, join(tmpDir, "frontend"))).toBe(true);
        const unrelated = join(dirname(tmpDir), `${basename(tmpDir)}-unrelated-stale`);
        const movedUnrelated = `${unrelated}.moved`;
        spawnSync(
            "git",
            ["worktree", "add", "-b", "unrelated-stale", unrelated],
            { cwd: join(tmpDir, "frontend"), stdio: "pipe" },
        );
        renameSync(unrelated, movedUnrelated);

        // Simulate: delete the worktree directory WITHOUT git cleanup
        // This leaves a stale registration in frontend/.git/worktrees/
        rmSync(wsFrontend, { recursive: true, force: true });

        // Put non-worktree content back (simulating submodule re-init)
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "app.ts"), "original");
        writeFileSync(join(wsFrontend, ".git"), "gitdir: /some/fake/modules/path\n");

        const result = fixBrokenWorktree(tmpDir, wsResult.workspacePath, "frontend", "stale-wt", true);

        expect(result).not.toBeNull();
        expect(result!.name).toBe("frontend");

        // Should be a valid worktree now
        expect(isValidWorktree(wsFrontend, join(tmpDir, "frontend"))).toBe(true);

        // Content should be preserved
        expect(existsSync(join(wsFrontend, "app.ts"))).toBe(true);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: join(tmpDir, "frontend"),
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(unrelated)}`);

        spawnSync("git", ["worktree", "remove", "--force", unrelated], {
            cwd: join(tmpDir, "frontend"),
            stdio: "pipe",
        });
        rmSync(movedUnrelated, { recursive: true, force: true });
    });

    it("preserves broken content and a stale registration for another branch", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        const wsResult = createWorkspace(tmpDir, "stale-collision");
        const nestedRepo = join(tmpDir, "frontend");
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        spawnSync("git", ["branch", "-m", "foreign-stale"], {
            cwd: wsFrontend,
            stdio: "pipe",
        });
        rmSync(wsFrontend, { recursive: true, force: true });
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "user.txt"), "preserve");
        writeFileSync(join(wsFrontend, ".git"), "gitdir: /foreign/metadata\n");

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "stale-collision",
            true,
        )).toThrow("belongs to another branch");

        expect(readFileSync(join(wsFrontend, "user.txt"), "utf-8")).toBe("preserve");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(wsFrontend)}`);
        expect(listed.stdout).toContain("branch refs/heads/foreign-stale");
    });

    it("restores stale registration and content when replacement merge fails", () => {
        initRepo(tmpDir);
        const nestedRepo = join(tmpDir, "frontend");
        initRepo(nestedRepo);
        writeFileSync(join(nestedRepo, "app.ts"), "tracked");
        spawnSync("git", ["add", "app.ts"], { cwd: nestedRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "tracked app"], {
            cwd: nestedRepo,
            stdio: "pipe",
        });
        const wsResult = createWorkspace(tmpDir, "stale-atomic");
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        rmSync(wsFrontend, { recursive: true, force: true });
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "app.ts"), "user work");
        writeFileSync(join(wsFrontend, ".git"), "gitdir: /broken/metadata\n");

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "stale-atomic",
            true,
        )).toThrow("Preserved content conflicts with the branch");

        expect(readFileSync(join(wsFrontend, "app.ts"), "utf-8")).toBe("user work");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
        });
        expect(listed.stdout).toContain(`worktree ${gitFixturePath(wsFrontend)}`);
        expect(listed.stdout).toContain("branch refs/heads/stale-atomic");
    });

    it("keeps the committed replacement when backup cleanup fails", () => {
        initRepo(tmpDir);
        const nestedRepo = join(tmpDir, "frontend");
        initRepo(nestedRepo);
        const wsResult = createWorkspace(tmpDir, "stale-cleanup");
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        rmSync(wsFrontend, { recursive: true, force: true });
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "user.txt"), "preserve");
        writeFileSync(join(wsFrontend, ".git"), "gitdir: /broken/metadata\n");
        let failedBackupPath = "";

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "stale-cleanup",
            true,
            {
                removeMergedBackup: (path) => {
                    failedBackupPath = path;
                    throw new Error("injected backup cleanup failure");
                },
            },
        )).toThrow("injected backup cleanup failure");

        expect(isValidWorktree(wsFrontend, nestedRepo)).toBe(true);
        expect(readFileSync(join(wsFrontend, "user.txt"), "utf-8")).toBe("preserve");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
        });
        expect(listed.stdout.split("\n").filter(line => line === `worktree ${gitFixturePath(wsFrontend)}`))
            .toHaveLength(1);
        expect(listed.stdout).toContain("branch refs/heads/stale-cleanup");

        removeWorkspace(tmpDir, "stale-cleanup", { force: true });
        expect(basename(dirname(failedBackupPath)))
            .toMatch(/^\.ccc-worktree-quarantine-/);
        rmSync(dirname(failedBackupPath), { recursive: true, force: true });
    });

    it("restores the original directory when checked-out content conflicts", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        writeFileSync(join(tmpDir, "frontend", "app.ts"), "tracked-base");
        spawnSync("git", ["add", "."], { cwd: join(tmpDir, "frontend"), stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "add app"], {
            cwd: join(tmpDir, "frontend"),
            stdio: "pipe",
        });

        const wsResult = createWorkspace(tmpDir, "conflict");
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        spawnSync("git", ["worktree", "remove", "--force", wsFrontend], {
            cwd: join(tmpDir, "frontend"),
            stdio: "pipe",
        });
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "app.ts"), "uncommitted-user-work");

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "conflict",
            true,
        )).toThrow("Preserved content conflicts with the branch");
        expect(readFileSync(join(wsFrontend, "app.ts"), "utf-8"))
            .toBe("uncommitted-user-work");
        expect(existsSync(join(wsFrontend, ".git"))).toBe(false);
    });

    it("removes a newly created nested branch after broken-content merge fails", () => {
        initRepo(tmpDir);
        const wsResult = createWorkspace(tmpDir, "new-conflict");
        const nestedRepo = join(tmpDir, "frontend");
        initRepo(nestedRepo);
        writeFileSync(join(nestedRepo, "app.ts"), "tracked-base");
        spawnSync("git", ["add", "app.ts"], { cwd: nestedRepo, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "tracked app"], {
            cwd: nestedRepo,
            stdio: "pipe",
        });
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "app.ts"), "uncommitted-user-work");

        expect(() => fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "new-conflict",
            true,
        )).toThrow("Preserved content conflicts with the branch");
        expect(branchExistsInRepo(nestedRepo, "new-conflict")).toBe("none");
        expect(readFileSync(join(wsFrontend, "app.ts"), "utf-8"))
            .toBe("uncommitted-user-work");
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(wsFrontend));
    });

    it("does not remove a pre-existing legacy backup path", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));
        const wsResult = createWorkspace(tmpDir, "legacy-backup");
        const wsFrontend = join(wsResult.workspacePath, "frontend");
        spawnSync("git", ["worktree", "remove", "--force", wsFrontend], {
            cwd: join(tmpDir, "frontend"),
            stdio: "pipe",
        });
        mkdirSync(wsFrontend);
        writeFileSync(join(wsFrontend, "wip.ts"), "preserve");
        const legacyBackup = `${wsFrontend}.ccc-backup`;
        mkdirSync(legacyBackup);
        writeFileSync(join(legacyBackup, "foreign.txt"), "foreign");

        const result = fixBrokenWorktree(
            tmpDir,
            wsResult.workspacePath,
            "frontend",
            "legacy-backup",
            true,
        );

        expect(result).not.toBeNull();
        expect(readFileSync(join(legacyBackup, "foreign.txt"), "utf-8")).toBe("foreign");
    });

    it("ignores deep repair requests beneath an ignored symlinked parent", () => {
        const external = join(dirname(tmpDir), `${basename(tmpDir)}-repair-external`);
        try {
            initRepo(tmpDir);
            writeFileSync(join(tmpDir, ".gitignore"), "services/\n");
            spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
            spawnSync("git", ["commit", "-m", "ignore services"], {
                cwd: tmpDir,
                stdio: "pipe",
            });
            const nestedRepo = join(tmpDir, "services", "private", "api");
            initRepo(nestedRepo);
            const wsResult = createWorkspace(tmpDir, "repair-parent-link");
            const nestedWorktree = join(
                wsResult.workspacePath,
                "services",
                "private",
                "api",
            );
            spawnSync("git", ["worktree", "remove", "--force", nestedWorktree], {
                cwd: nestedRepo,
                stdio: "pipe",
            });
            rmSync(join(wsResult.workspacePath, "services"), {
                recursive: true,
                force: true,
            });
            mkdirSync(join(external, "private", "api"), { recursive: true });
            writeFileSync(join(external, "private", "api", "preserve.txt"), "external");
            symlinkSync(
                external,
                join(wsResult.workspacePath, "services"),
                process.platform === "win32" ? "junction" : "dir",
            );

            expect(fixBrokenWorktree(
                tmpDir,
                wsResult.workspacePath,
                "services/private/api",
                "repair-parent-link",
                true,
            )).toBeNull();
            expect(readFileSync(
                join(external, "private", "api", "preserve.txt"),
                "utf-8",
            )).toBe("external");
        } finally {
            rmSync(external, { recursive: true, force: true });
        }
    });

    it("repairs broken nested repositories and submodules as linked worktrees", () => {
        const submoduleOrigin = join(dirname(tmpDir), `${basename(tmpDir)}-repair-submodule`);
        try {
            initRepo(tmpDir);
            initRepo(submoduleOrigin);
            writeFileSync(join(submoduleOrigin, "child.txt"), "child");
            spawnSync("git", ["add", "child.txt"], {
                cwd: submoduleOrigin,
                stdio: "pipe",
            });
            spawnSync("git", ["commit", "-m", "add child"], {
                cwd: submoduleOrigin,
                stdio: "pipe",
            });
            const nestedRepo = join(tmpDir, "platform");
            initRepo(nestedRepo);
            const added = spawnSync(
                "git",
                [
                    "-c",
                    "protocol.file.allow=always",
                    "submodule",
                    "add",
                    submoduleOrigin,
                    "modules/child",
                ],
                { cwd: nestedRepo, encoding: "utf-8", stdio: "pipe" },
            );
            expect(added.status, added.stderr).toBe(0);
            spawnSync("git", ["commit", "-am", "add child submodule"], {
                cwd: nestedRepo,
                stdio: "pipe",
            });
            const previousAllowedProtocol = process.env.GIT_ALLOW_PROTOCOL;
            process.env.GIT_ALLOW_PROTOCOL = "file";
            try {
                const wsResult = createWorkspace(tmpDir, "repair-submodule");
                const nestedWorktree = join(wsResult.workspacePath, "platform");
                const childSource = join(nestedRepo, "modules", "child");
                const childWorktree = join(nestedWorktree, "modules", "child");
                spawnSync("git", ["worktree", "remove", "--force", childWorktree], {
                    cwd: childSource,
                    stdio: "pipe",
                });
                spawnSync("git", ["worktree", "remove", "--force", nestedWorktree], {
                    cwd: nestedRepo,
                    stdio: "pipe",
                });
                mkdirSync(nestedWorktree, { recursive: true });
                writeFileSync(join(nestedWorktree, "preserve.txt"), "preserve");
                mkdirSync(join(nestedWorktree, "modules", "child"), {
                    recursive: true,
                });
                writeFileSync(
                    join(nestedWorktree, "modules", "child", ".git"),
                    "gitdir: /unowned/stale/metadata\n",
                );

                const fixed = fixBrokenWorktree(
                    tmpDir,
                    wsResult.workspacePath,
                    "platform",
                    "repair-submodule",
                    true,
                );
                const fixedChild = fixBrokenWorktree(
                    tmpDir,
                    wsResult.workspacePath,
                    "platform/modules/child",
                    "repair-submodule",
                    true,
                );

                expect(fixed).not.toBeNull();
                expect(fixedChild).not.toBeNull();
                expect(readFileSync(
                    join(childWorktree, "child.txt"),
                    "utf-8",
                )).toBe("child");
                expect(isValidWorktree(childWorktree, childSource)).toBe(true);
                expect(readFileSync(join(nestedWorktree, "preserve.txt"), "utf-8"))
                    .toBe("preserve");
                expect(readFileSync(
                    join(childWorktree, ".git"),
                    "utf-8",
                )).not.toContain("/unowned/stale/metadata");
            } finally {
                if (previousAllowedProtocol === undefined) {
                    delete process.env.GIT_ALLOW_PROTOCOL;
                } else {
                    process.env.GIT_ALLOW_PROTOCOL = previousAllowedProtocol;
                }
            }
        } finally {
            rmSync(submoduleOrigin, { recursive: true, force: true });
        }
    });
});

describe("removeWorkspace (unified mode)", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("removes unified worktree", () => {
        initRepo(tmpDir);

        const wsResult = createWorkspace(tmpDir, "to-remove");
        expect(existsSync(wsResult.workspacePath)).toBe(true);

        const removeResult = removeWorkspace(tmpDir, "to-remove");
        expect(removeResult.errors).toHaveLength(0);
        expect(removeResult.removed).toHaveLength(1);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("removes unified worktree with nested git repo worktrees", () => {
        initRepo(tmpDir);
        initRepo(join(tmpDir, "frontend"));

        const wsResult = createWorkspace(tmpDir, "nested-rm");
        expect(existsSync(wsResult.workspacePath)).toBe(true);
        expect(existsSync(join(wsResult.workspacePath, "frontend"))).toBe(true);

        const removeResult = removeWorkspace(tmpDir, "nested-rm");
        expect(removeResult.errors).toHaveLength(0);
        expect(removeResult.removed).toContain("frontend");
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("preserves ignored files of nested worktrees unless removal is forced", () => {
        initRepo(tmpDir);
        const nested = join(tmpDir, "frontend");
        initRepo(nested);
        writeFileSync(join(nested, ".gitignore"), ".env\nnode_modules/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: nested, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore env"], { cwd: nested, stdio: "pipe" });
        const workspace = createWorkspace(tmpDir, "nested-ignored").workspacePath;
        const ignoredFile = join(workspace, "frontend", ".env");
        writeFileSync(ignoredFile, "SECRET=1");

        const refused = removeWorkspace(tmpDir, "nested-ignored");
        expect(refused.errors).toEqual([
            "frontend: nested worktree contains ignored files, use --force to delete it",
        ]);
        expect(refused.removed).toEqual([]);
        expect(readFileSync(ignoredFile, "utf-8")).toBe("SECRET=1");
        expect(isValidWorktree(join(workspace, "frontend"), nested)).toBe(true);

        const forced = removeWorkspace(tmpDir, "nested-ignored", { force: true });
        expect(forced.errors).toEqual([]);
        expect(existsSync(workspace)).toBe(false);
    });

    it("preserves dirty legacy submodule checkouts unless removal is forced", () => {
        initRepo(join(tmpDir, "repo-a"));
        initWithSubmodules(tmpDir);
        const workspace = getWorkspacePath(tmpDir, "legacy-submodule");
        const added = spawnSync(
            "git",
            ["worktree", "add", "-b", "legacy-submodule", workspace],
            { cwd: tmpDir, encoding: "utf-8", stdio: "pipe" },
        );
        expect(added.status, added.stderr).toBe(0);
        const initialized = spawnSync(
            "git",
            [
                "-c",
                "protocol.file.allow=always",
                "-c",
                "submodule.repo-a.update=checkout",
                "submodule",
                "update",
                "--init",
                "--recursive",
            ],
            { cwd: workspace, encoding: "utf-8", stdio: "pipe" },
        );
        expect(initialized.status, initialized.stderr).toBe(0);
        const dirtyFile = join(workspace, "repo-a", "precious.txt");
        writeFileSync(dirtyFile, "preserve");

        expect(() => assertWorkspaceBranch(
            workspace,
            "legacy-submodule",
            spawnSync,
            tmpDir,
        )).toThrow("is not a linked worktree");
        const refused = removeWorkspace(tmpDir, "legacy-submodule");
        expect(refused.errors.join("; "))
            .toContain("tracked submodule contains modified or untracked files");
        expect(readFileSync(dirtyFile, "utf-8")).toBe("preserve");
        expect(existsSync(workspace)).toBe(true);

        const exclude = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], {
            cwd: join(workspace, "repo-a"), encoding: "utf-8", stdio: "pipe",
        }).stdout.trim();
        mkdirSync(dirname(exclude), { recursive: true });
        writeFileSync(exclude, "precious.txt\n");
        expect(removeWorkspace(tmpDir, "legacy-submodule").errors).toEqual([
            "repo-a: tracked submodule contains ignored files, use --force to delete it",
        ]);
        expect(readFileSync(dirtyFile, "utf-8")).toBe("preserve");

        const forced = removeWorkspace(
            tmpDir,
            "legacy-submodule",
            { force: true },
        );
        expect(forced.errors).toEqual([]);
        expect(existsSync(workspace)).toBe(false);
    });

    it("removes only the root workspace when ignored repositories exist", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/private/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const nestedRepo = join(tmpDir, "services", "private", "api");
        initRepo(nestedRepo);

        const wsResult = createWorkspace(tmpDir, "deep-nested-rm");
        const nestedWorktree = join(
            wsResult.workspacePath,
            "services",
            "private",
            "api",
        );
        expect(existsSync(nestedWorktree)).toBe(false);

        const removeResult = removeWorkspace(tmpDir, "deep-nested-rm");

        expect(removeResult.errors, removeResult.errors.join("; ")).toHaveLength(0);
        expect(removeResult.removed).not.toContain("services/private/api");
        expect(existsSync(wsResult.workspacePath)).toBe(false);
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: nestedRepo,
            encoding: "utf-8",
            stdio: "pipe",
        });
        expect(listed.stdout).not.toContain(gitFixturePath(nestedWorktree));
        expect(branchExistsInRepo(nestedRepo, "deep-nested-rm")).toBe("none");
    });

    it("removes nested repository worktrees from the deepest repository first", () => {
        initRepo(tmpDir);
        const outerRepo = join(tmpDir, "platform");
        initRepo(outerRepo);
        const innerRepo = join(outerRepo, "tool");
        initRepo(innerRepo);
        const wsResult = createWorkspace(tmpDir, "recursive-remove");

        const removeResult = removeWorkspace(tmpDir, "recursive-remove");

        expect(removeResult.errors).toEqual([]);
        expect(removeResult.removed.slice(0, 2)).toEqual([
            "platform/tool",
            "platform",
        ]);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });

    it("leaves ignored repositories untouched during workspace removal", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const nestedRepo = join(tmpDir, "services", "private", "api");
        initRepo(nestedRepo);
        const wsResult = createWorkspace(tmpDir, "external-remove");
        const nestedWorktree = join(
            wsResult.workspacePath,
            "services",
            "private",
            "api",
        );
        expect(existsSync(nestedWorktree)).toBe(false);

        const removeResult = removeWorkspace(tmpDir, "external-remove", {
            force: true,
        });

        expect(removeResult.errors).toEqual([]);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
        expect(branchExistsInRepo(nestedRepo, "external-remove")).toBe("none");
    });

    it("preserves legacy ignored workspace repositories unless removal is forced", () => {
        initRepo(tmpDir);
        writeFileSync(join(tmpDir, ".gitignore"), "services/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: tmpDir, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore services"], {
            cwd: tmpDir,
            stdio: "pipe",
        });
        const wsResult = createWorkspace(tmpDir, "legacy-ignored-remove");
        const legacyRepository = join(
            wsResult.workspacePath,
            "services",
            "private",
            "api",
        );
        initRepo(legacyRepository);
        writeFileSync(join(legacyRepository, "precious.txt"), "preserve");

        const refused = removeWorkspace(tmpDir, "legacy-ignored-remove");

        expect(refused.errors).toContain(
            "root worktree contains ignored files, use --force to delete it",
        );
        expect(readFileSync(join(legacyRepository, "precious.txt"), "utf-8"))
            .toBe("preserve");
        expect(existsSync(wsResult.workspacePath)).toBe(true);

        const forced = removeWorkspace(tmpDir, "legacy-ignored-remove", {
            force: true,
        });
        expect(forced.errors).toEqual([]);
        expect(existsSync(wsResult.workspacePath)).toBe(false);
    });
});

// === getWorktreeGitMounts Tests ===

describe("getWorktreeGitMounts", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `wt-mounts-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("returns empty for regular git repo (not a worktree)", () => {
        const repoPath = join(tmpDir, "repo");
        initRepo(repoPath);

        const mounts = getWorktreeGitMounts(repoPath);
        expect(mounts).toEqual([]);
    });

    it("returns empty for non-existent directory", () => {
        const mounts = getWorktreeGitMounts(join(tmpDir, "nonexistent"));
        expect(mounts).toEqual([]);
    });

    it("fails closed when required worktree metadata disappears", () => {
        const missing = join(tmpDir, "missing-worktree");
        mkdirSync(missing);

        expect(() => getWorktreeGitMounts(missing, true))
            .toThrow("Required worktree metadata is missing");
    });

    it("fails closed when required worktree metadata is a regular repository directory", () => {
        const repoPath = join(tmpDir, "regular");
        initRepo(repoPath);

        expect(() => getWorktreeGitMounts(repoPath, true))
            .toThrow("Required worktree metadata is invalid");
    });

    it("returns empty for non-git directory", () => {
        const dirPath = join(tmpDir, "plain");
        mkdirSync(dirPath);
        writeFileSync(join(dirPath, "file.txt"), "hello");

        const mounts = getWorktreeGitMounts(dirPath);
        expect(mounts).toEqual([]);
    });

    it("returns mounts for a worktree directory", () => {
        const repoPath = join(tmpDir, "source");
        initRepo(repoPath);

        const wtPath = join(tmpDir, "source--feat");
        spawnSync("git", ["worktree", "add", "-b", "feat", wtPath], {
            cwd: repoPath,
            stdio: "pipe",
        });

        const mounts = getWorktreeGitMounts(wtPath);
        expect(mounts.length).toBeGreaterThanOrEqual(1);

        // Should include mount at the absolute host path of source .git
        const sourceGitDir = join(repoPath, ".git");
        const absoluteMount = mounts.find((m) => m.hostPath === sourceGitDir && m.containerPath === sourceGitDir);
        expect(absoluteMount).toBeDefined();

        // Should include mount at /project/<basename>/.git for relative refs
        const relativeMount = mounts.find((m) => m.containerPath === "/project/source/.git");
        expect(relativeMount).toBeDefined();
        expect(relativeMount!.hostPath).toBe(sourceGitDir);
    });

    it("maps a Windows gitdir to a valid absolute Linux container destination", () => {
        expect(containerGitSourceMountPath(
            "/project/repo--feature-id",
            "../repo/.git/worktrees/repo--feature",
            "win32",
        )).toBe("/project/repo/.git");
    });

    it("rejects cross-volume Windows worktree metadata", () => {
        expect(() => portableWorktreeGitDirectory(
            "D:\\work\\repo--feature",
            "C:\\source\\repo\\.git\\worktrees\\repo--feature",
            "win32",
        )).toThrow("crosses incompatible filesystem roots");
    });

    it("accepts case aliases for the same Windows worktree metadata path", () => {
        expect(portableWorktreeGitDirectory(
            "C:\\Work\\repo--feature",
            "c:\\work\\repo\\.git\\worktrees\\repo--feature",
            "win32",
        )).toBe("../repo/.git/worktrees/repo--feature");
    });

    it("writes Git for Windows backpointers with forward slashes", () => {
        expect(portableWorktreeBackpointer(
            "C:\\Work\\repo--feature\\.git",
            "win32",
        )).toBe("C:/Work/repo--feature/.git");
        expect(() => portableWorktreeBackpointer("repo--feature\\.git", "win32"))
            .toThrow("absolute path");
    });

    it("normalizes worktree metadata for host and container portability", () => {
        const repoPath = join(tmpDir, "portable-source");
        initRepo(repoPath);
        const wtPath = join(tmpDir, "portable-source--feat");
        spawnSync("git", ["worktree", "add", "-b", "portable-feat", wtPath], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const gitFile = join(wtPath, ".git");
        expect(readFileSync(gitFile, "utf-8")).toContain(gitFixturePath(join(repoPath, ".git")));

        const mounts = getWorktreeGitMounts(
            wtPath,
            true,
            "/project/portable-source--feat-id",
        );

        const gitLink = readFileSync(gitFile, "utf-8").trim();
        expect(gitLink).toMatch(/^gitdir: \.\.\/portable-source\/\.git\/worktrees\//);
        expect(gitLink).not.toMatch(/[A-Za-z]:[\\/]/);
        expect(mounts.some((mount) => (
            mount.hostPath === join(repoPath, ".git")
            && mount.containerPath === "/project/portable-source/.git"
            && mount.presence === "core"
        ))).toBe(true);
        const managementDirectory = resolve(
            wtPath,
            gitLink.replace(/^gitdir:\s*/, ""),
        );
        const compatibilityMount = mounts.find((mount) => (
            mount.containerPath
            === "/project/portable-source/.git/worktrees/portable-source--feat/gitdir"
        ));
        expect(compatibilityMount).toBeDefined();
        expect(compatibilityMount).toMatchObject({ presence: "core", readonly: true });
        expect(readFileSync(compatibilityMount!.hostPath, "utf-8")).toBe(
            "/project/portable-source--feat-id/.git\n",
        );
        expect(mounts.every((mount) => (
            mount.containerPath.startsWith("/")
            && !/[A-Za-z]:[\\/]/.test(mount.containerPath)
        ))).toBe(true);
        expect(compatibilityMount!.hostPath).toBe(
            join(managementDirectory, ".ccc-container-gitdir"),
        );

        expect(() => getWorktreeGitMounts(
            wtPath,
            true,
            "/project/portable-source--feat-id",
        )).not.toThrow();
        expect(readdirSync(wtPath).filter((entry) => (
            entry.includes(".git.ccc-")
            && (entry.endsWith(".tmp") || entry.endsWith(".backup"))
        ))).toEqual([]);

        const status = spawnSync("git", ["status", "--short"], {
            cwd: wtPath,
            encoding: "utf-8",
        });
        expect(status.status).toBe(0);
    });

    function compatibilityBackpointerFixture() {
        const source = join(tmpDir, "compatibility-source");
        const workspace = join(tmpDir, "compatibility-workspace");
        initRepo(source);
        const added = spawnSync("git", ["worktree", "add", "-b", "compatibility", workspace], {
            cwd: source, encoding: "utf-8", stdio: "pipe",
        });
        expect(added.status, added.stderr).toBe(0);
        const management = resolve(workspace, readFileSync(join(workspace, ".git"), "utf-8")
            .trim().replace(/^gitdir:\s*/, ""));
        return { source, workspace, management, compatibility: join(management, ".ccc-container-gitdir") };
    }

    it("repairs an empty generated backpointer directory and preserves usable Git metadata", () => {
        const f = compatibilityBackpointerFixture();
        mkdirSync(f.compatibility);
        writeFileSync(join(f.workspace, "untracked.txt"), "work in progress\n");
        const registration = readFileSync(join(f.management, "gitdir"));
        const mounts = getWorktreeGitMounts(f.workspace, true, "/project/compatibility");
        expect(lstatSync(f.compatibility).isFile()).toBe(true);
        expect(readFileSync(f.compatibility, "utf-8")).toBe("/project/compatibility/.git\n");
        expect(mounts.find(mount => mount.hostPath === f.compatibility)).toMatchObject({ presence: "core", readonly: true });
        expect(readFileSync(join(f.management, "gitdir"))).toEqual(registration);
        expect(() => getWorktreeGitMounts(f.workspace, true, "/project/compatibility")).not.toThrow();
        expect(readdirSync(f.management).filter(name => name.startsWith(".ccc-worktree-quarantine-"))).toEqual([]);
        const status = spawnSync("git", ["status", "--porcelain"], {
            cwd: f.workspace, encoding: "utf-8", stdio: "pipe",
        });
        expect(status.status, status.stderr).toBe(0);
        expect(status.stdout).toBe("?? untracked.txt\n");
        expect(readFileSync(join(f.workspace, "untracked.txt"), "utf-8")).toBe("work in progress\n");
    });

    it("preserves nonempty generated backpointer directories without moving their content", () => {
        const f = compatibilityBackpointerFixture();
        mkdirSync(f.compatibility);
        writeFileSync(join(f.compatibility, "keep.txt"), "do not delete\n");
        const before = lstatSync(f.compatibility, { bigint: true });
        expect(() => getWorktreeGitMounts(f.workspace, true, "/project/compatibility"))
            .toThrow("Container worktree backpointer is not a regular file");
        expect(lstatSync(f.compatibility, { bigint: true }).ino).toBe(before.ino);
        expect(readFileSync(join(f.compatibility, "keep.txt"), "utf-8")).toBe("do not delete\n");
        expect(readdirSync(f.management).filter(name => name.startsWith(".ccc-worktree-quarantine-"))).toEqual([]);
    });

    it("preserves linked generated backpointer directories and their targets", () => {
        const f = compatibilityBackpointerFixture();
        const target = join(tmpDir, "external-backpointer-target");
        mkdirSync(target);
        directorySymlink(target, f.compatibility);
        expect(() => getWorktreeGitMounts(f.workspace, true, "/project/compatibility"))
            .toThrow("Container worktree backpointer is not a regular file");
        expect(lstatSync(f.compatibility).isSymbolicLink()).toBe(true);
        expect(readdirSync(target)).toEqual([]);
    });

    it("preserves a successor directory that replaces a generated backpointer during repair", () => {
        const f = compatibilityBackpointerFixture();
        mkdirSync(f.compatibility);
        const held = join(f.management, "held-backpointer-directory");
        const realRename = filesystem.renameSync;
        let displaced: string | undefined;
        const rename = vi.spyOn(filesystem, "renameSync").mockImplementation((from, to) => {
            if (String(from) === f.compatibility && displaced === undefined) {
                realRename(from, held);
                mkdirSync(f.compatibility);
                writeFileSync(join(f.compatibility, "keep.txt"), "concurrent content\n");
                displaced = String(to);
            }
            return realRename(from, to);
        });
        syncBuiltinESMExports();
        try {
            expect(() => getWorktreeGitMounts(f.workspace, true, "/project/compatibility"))
                .toThrow(/backpointer repair failed.*displaced entry preserved at/);
        } finally {
            rename.mockRestore();
            syncBuiltinESMExports();
        }
        expect(displaced).toBeDefined();
        expect(readFileSync(join(displaced!, "keep.txt"), "utf-8")).toBe("concurrent content\n");
        expect(readdirSync(held)).toEqual([]);
    });

    it.skipIf(process.platform === "win32")("rejects same-inode pointer mutation during ownership validation", () => {
        const repoPath = join(tmpDir, "mutation-source");
        initRepo(repoPath);
        const wtPath = join(tmpDir, "mutation-source--feat");
        spawnSync("git", ["worktree", "add", "-b", "mutation-feat", wtPath], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const gitFile = join(wtPath, ".git");
        const originalGitFile = readFileSync(gitFile, "utf-8");

        try {
            expect(() => withGitMetadataMutation(
                gitFile,
                null,
                () => getWorktreeGitMounts(
                    wtPath,
                    true,
                    "/project/mutation-source--feat",
                ),
            )).toThrow(/metadata changed|metadata is invalid/i);
            expect(readFileSync(gitFile, "utf-8"))
                .toBe("gitdir: /ccc-test-missing-gitdir\n");
        } finally {
            writeFileSync(gitFile, originalGitFile);
        }
    });

    it("rejects a forged registration backpointer before creating mounts", () => {
        const repoPath = join(tmpDir, "forged-registration-source");
        initRepo(repoPath);
        const wtPath = join(tmpDir, "forged-registration-source--feat");
        spawnSync("git", ["worktree", "add", "-b", "forged-registration", wtPath], {
            cwd: repoPath,
            stdio: "pipe",
        });
        const managementDirectory = resolve(
            wtPath,
            readFileSync(join(wtPath, ".git"), "utf-8")
                .trim()
                .replace(/^gitdir:\s*/, ""),
        );
        writeFileSync(join(managementDirectory, "gitdir"), "/etc/passwd\n");
        const compatibility = join(managementDirectory, ".ccc-container-gitdir");
        mkdirSync(compatibility);

        expect(() => getWorktreeGitMounts(
            wtPath,
            true,
            "/project/forged-registration-source--feat-id",
        )).toThrow(/worktree metadata is invalid|registration ownership could not be verified/i);
        expect(lstatSync(compatibility).isDirectory()).toBe(true);
    });

    it("returns verified mounts for every repository in a multi-repo workspace", () => {
        const sourcePath = join(tmpDir, "multi-source");
        mkdirSync(sourcePath);
        initRepo(join(sourcePath, "repo-a"));
        initRepo(join(sourcePath, "repo-b"));
        const result = createWorkspace(sourcePath, "multi-mounts");

        const mounts = getWorktreeGitMounts(result.workspacePath, true);
        expect(mounts.some((mount) => (
            mount.hostPath === join(sourcePath, "repo-a", ".git")
        ))).toBe(true);
        expect(mounts.some((mount) => (
            mount.hostPath === join(sourcePath, "repo-b", ".git")
        ))).toBe(true);
    });

    it("projects a deep tracked submodule worktree without prunable metadata", () => {
        const sourcePath = join(tmpDir, "submodule-source");
        const origin = join(tmpDir, "submodule-origin");
        initRepo(sourcePath);
        initRepo(origin);
        const added = spawnSync(
            "git",
            [
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                origin,
                "services/catchy-api",
            ],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        );
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], {
            cwd: sourcePath,
            stdio: "pipe",
        });
        const result = createWorkspace(sourcePath, "submodule-mounts");
        const sourceSubmodule = join(sourcePath, "services", "catchy-api");
        const workspaceSubmodule = join(
            result.workspacePath,
            "services",
            "catchy-api",
        );

        expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
        const commonGitDirectory = resolve(
            sourceSubmodule,
            spawnSync(
                "git",
                ["rev-parse", "--git-common-dir"],
                {
                    cwd: sourceSubmodule,
                    encoding: "utf-8",
                    stdio: "pipe",
                },
            ).stdout.trim(),
        );
        const containerWorkspace = "/project/submodule-source--submodule-mounts";
        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            containerWorkspace,
        );

        expect(mounts.some(({ hostPath }) => (
            hostPath === commonGitDirectory
        ))).toBe(true);
        expect(mounts.some(({ containerPath }) => (
            containerPath === "/project/services/catchy-api/.git"
        ))).toBe(true);
        const workspaceGitFile = join(workspaceSubmodule, ".git");
        const forwardPointer = readFileSync(workspaceGitFile, "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        expect(forwardPointer).not.toMatch(/^[A-Za-z]:[\\/]/);
        expect(forwardPointer).not.toMatch(/^\//);
        const managementDirectory = resolve(workspaceSubmodule, forwardPointer);
        const backpointer = readFileSync(
            join(managementDirectory, "gitdir"),
            "utf-8",
        ).trim();
        expect(resolve(backpointer)).toBe(workspaceGitFile);

        const containerGitFileDirectory = posix.join(
            containerWorkspace,
            "services/catchy-api",
        );
        const actualContainerGitFile = posix.join(
            containerGitFileDirectory,
            ".git",
        );
        const containerManagementDirectory = posix.resolve(
            containerGitFileDirectory,
            forwardPointer.replace(/\\/g, "/"),
        );
        const compatibilityMount = mounts.find(({ containerPath }) => (
            containerPath === posix.join(containerManagementDirectory, "gitdir")
        ));
        expect(compatibilityMount).toBeDefined();
        expect(readFileSync(compatibilityMount!.hostPath, "utf-8"))
            .toBe(`${actualContainerGitFile}\n`);
        expect(compatibilityMount!.hostPath)
            .toBe(join(managementDirectory, ".ccc-container-gitdir"));

        const listed = spawnSync(
            "git",
            ["--git-dir", commonGitDirectory, "worktree", "list", "--porcelain"],
            { encoding: "utf-8", stdio: "pipe" },
        );
        expect(listed.status, listed.stderr).toBe(0);
        expect(listed.stdout).not.toContain("prunable");
    });

    it("projects every sibling tracked submodule common directory at its gitdir target", () => {
        const sourcePath = join(tmpDir, "PAY");
        initRepo(sourcePath);
        const repositoryNames = [
            "ctms-api",
            "ctms-webapp",
            "pay-api",
            "pay-webapp",
        ];
        for (const name of repositoryNames) {
            const repository = join(sourcePath, name);
            initRepo(repository);
            const head = spawnSync(
                "git",
                ["rev-parse", "HEAD"],
                { cwd: repository, encoding: "utf-8", stdio: "pipe" },
            ).stdout.trim();
            const tracked = spawnSync(
                "git",
                ["update-index", "--add", "--cacheinfo", `160000,${head},${name}`],
                { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
            );
            expect(tracked.status, tracked.stderr).toBe(0);
        }
        spawnSync("git", ["commit", "-m", "add sibling Gitlinks"], {
            cwd: sourcePath,
            stdio: "pipe",
        });
        expect(existsSync(join(sourcePath, ".gitmodules"))).toBe(false);
        const result = createWorkspace(sourcePath, "DEV-208-1");
        const containerWorkspace = "/project/PAY--DEV-208-1";

        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            containerWorkspace,
        );

        for (const name of repositoryNames) {
            const workspaceRepository = join(result.workspacePath, name);
            const pointer = readFileSync(join(workspaceRepository, ".git"), "utf-8")
                .trim()
                .replace(/^gitdir:\s*/, "")
                .replace(/\\/g, "/");
            const containerGitFileDirectory = posix.join(containerWorkspace, name);
            const expectedCommonDirectory = containerGitSourceMountPath(
                containerGitFileDirectory,
                pointer,
            );
            const sourceCommonDirectory = resolve(
                workspaceRepository,
                pointer,
                "..",
                "..",
            );
            expect(mounts).toContainEqual(expect.objectContaining({
                hostPath: sourceCommonDirectory,
                containerPath: expectedCommonDirectory,
            }));
        }
    });

    describe.each(["services/catchy-api", "services/café"])("workspace Gitlinks absent from the source's current index (%s)", childPath => {
        let sourcePath: string;
        let sourceSubmodule: string;
        let workspacePath: string;
        let workspaceSubmodule: string;
        const branch = "source-inventory";

        function git(cwd: string, args: string[]): string {
            const result = spawnSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" });
            expect(result.error).toBeUndefined();
            expect(result.status, result.stderr).toBe(0);
            return result.stdout;
        }

        function capture() {
            return (readdirSync(tmpDir, { recursive: true }) as string[]).sort().flatMap(name => {
                const path = join(tmpDir, name);
                const stat = lstatSync(path);
                return stat.isFile() || stat.isSymbolicLink()
                    ? [{ name, ino: stat.ino, mode: stat.mode,
                        contents: stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path) }]
                    : [];
            });
        }

        function targetsWorkspaceInventory(options: { cwd?: string; env?: NodeJS.ProcessEnv } | undefined): boolean {
            if (options?.cwd === workspacePath || options?.env?.GIT_WORK_TREE === workspacePath) return true;
            const privateTree = options?.env?.GIT_WORK_TREE;
            const privateGit = options?.env?.GIT_DIR;
            return !!privateTree && !!privateGit
                && basename(dirname(privateTree)).startsWith("ccc-workspace-index-")
                && options?.cwd === privateTree && privateGit === join(privateTree, ".git")
                && options?.env?.GIT_INDEX_FILE === join(privateGit, "index")
                && resolve(privateGit, readFileSync(join(privateGit, "commondir"), "utf-8").trim())
                    === join(sourcePath, ".git");
        }

        beforeEach(() => {
            sourcePath = join(tmpDir, "source-inventory-root");
            const origin = join(tmpDir, "source-inventory-origin");
            initRepo(sourcePath);
            initRepo(origin);
            const baseBranch = git(sourcePath, ["branch", "--show-current"]).trim();
            git(sourcePath, ["switch", "-c", "source-inventory-with-submodule"]);
            git(sourcePath, ["-c", "protocol.file.allow=always", "submodule", "add", origin, childPath]);
            git(sourcePath, ["commit", "-am", "add submodule"]);
            workspacePath = createWorkspace(sourcePath, branch).workspacePath;
            sourceSubmodule = join(sourcePath, ...childPath.split("/"));
            workspaceSubmodule = join(workspacePath, ...childPath.split("/"));
            git(sourcePath, ["switch", baseBranch]);
            expect(git(sourcePath, ["ls-files", "--stage", "--", childPath])).toBe("");
            expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
            writeFileSync(join(workspacePath, ".gitmodules"),
                "[submodule \"stale\"]\n\tpath = services/stale\n\turl = ../stale\n");
            writeFileSync(join(workspacePath, "init.txt"), "uncommitted root work\n");
            writeFileSync(join(workspaceSubmodule, "init.txt"), "uncommitted child work\n");
            writeFileSync(join(workspaceSubmodule, "untracked.txt"), "untracked child work\n");
            writeFileSync(join(workspaceSubmodule, "staged.txt"), "staged child work\n");
            git(workspaceSubmodule, ["add", "staged.txt"]);
        });

        it("projects tracked submodules from the target worktree index when its checkout metadata is stale", () => {
            expect(isWorktreeWorkspace(workspacePath), "ordinary index remains a supported workspace").toBe(true);
            git(workspacePath, ["update-index", "--split-index"]);
            const sharedIndexValue = git(workspacePath, ["rev-parse", "--shared-index-path"]).trim();
            expect(sharedIndexValue).not.toBe("");
            const sharedIndex = resolve(workspacePath, sharedIndexValue);
            expect(existsSync(sharedIndex)).toBe(true);
            if (childPath === "services/café") {
                expect(git(workspacePath, ["ls-files", "--stage", "--", childPath])).toContain('"services/caf\\303\\251"');
            }
            const mounts = getWorktreeGitMounts(workspacePath, true,
                "/project/source-inventory-root--source-inventory");
            const workspaceSubmoduleGit = `/project/source-inventory-root--source-inventory/${childPath}/.git`;
            const commonGitDirectory = resolve(sourceSubmodule,
                git(sourceSubmodule, ["rev-parse", "--git-common-dir"]).trim());
            expect(mounts.some(({ hostPath }) => hostPath === commonGitDirectory)).toBe(true);
            expect(mounts.some(({ hostPath, containerPath }) => (
                hostPath.endsWith(".ccc-container-gitdir")
                && readFileSync(hostPath, "utf-8") === `${workspaceSubmoduleGit}\n`
                && containerPath.endsWith("/gitdir")
            ))).toBe(true);

            const before = capture();
            expect(isWorktreeWorkspace(workspacePath)).toBe(true);
            expect(detectWorktreeWorkspaceBranch(workspacePath)).toBe(branch);
            expect(() => assertWorkspaceReady(workspacePath, spawnSync, sourcePath)).not.toThrow();
            expect(() => assertWorkspaceReady(workspacePath)).not.toThrow();
            const env = { ...process.env };
            delete env.VITEST;
            const cli = spawnSync(process.execPath, [
                resolve("dist/index.js"), `@${branch}`, "profile", "list",
            ], { cwd: sourcePath, input: "n\n", env, encoding: "utf-8", stdio: "pipe", timeout: 120000 });
            const output = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
            expect(cli.status, output).toBe(0);
            expect(output).not.toMatch(/unowned Git repository|not owned by its source|Stash content and recreate/);
            expect(resolve(workspacePath, git(workspacePath, ["rev-parse", "--shared-index-path"]).trim())).toBe(sharedIndex);
            expect(capture(), "readiness and CLI reopen preserve Git metadata, registrations, and working files").toEqual(before);
        });

        // One Unicode row pins default Git path quoting; ownership refusals share the ASCII fixture.
        if (childPath !== "services/catchy-api") return;

        it.each([false, true])("refuses a same-path foreign registered child (forged source metadata=%s)", forged => {
            git(sourceSubmodule, ["worktree", "remove", "--force", workspaceSubmodule]);
            const foreign = join(tmpDir, "foreign-source");
            initRepo(foreign);
            git(foreign, ["worktree", "add", "-b", "foreign-child", workspaceSubmodule]);
            writeFileSync(join(workspaceSubmodule, "untracked.txt"), "foreign work to preserve\n");
            expect(isValidWorktree(workspaceSubmodule, foreign)).toBe(true);
            if (forged) {
                overwriteGitFixtureFile(join(sourceSubmodule, ".git"), `gitdir: ${join(foreign, ".git")}\n`);
            }
            const before = capture();
            expect(() => isWorktreeWorkspace(workspacePath)).toThrow(/owned|source|metadata/);
            expect(() => assertWorkspaceReady(workspacePath, spawnSync, sourcePath)).toThrow(/owned|source|metadata/);
            expect(() => assertWorkspaceReady(workspacePath)).toThrow(/owned|source|metadata/);
            expect(capture(), "foreign registration and history remain untouched").toEqual(before);
        });

        it("binds registered-child validation to the source identity that passed storage qualification across an ABA swap", () => {
            git(sourceSubmodule, ["worktree", "remove", "--force", workspaceSubmodule]);
            const foreign = join(tmpDir, "foreign-race-source");
            initRepo(foreign);
            git(foreign, ["worktree", "add", "-b", "foreign-race-child", workspaceSubmodule]);
            writeFileSync(join(workspaceSubmodule, "untracked.txt"), "foreign race work\n");
            const sourceGit = join(sourceSubmodule, ".git");
            const original = readFileSync(sourceGit, "utf-8");
            const replacement = `gitdir: ${join(foreign, ".git")}\n`;
            // The foreign registration really qualifies if the path is recaptured as B.
            try {
                overwriteGitFixtureFile(sourceGit, replacement);
                expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
            } finally {
                overwriteGitFixtureFile(sourceGit, original);
            }
            const before = capture();
            const realRead = filesystem.readFileSync;
            const realSpawn = childProcess.spawnSync;
            let storageDeclarationObserved = false;
            let swapped = false;
            let foreignRegistryCompleted = false;
            let restoredInsideValidation = false;
            const spawn = vi.spyOn(childProcess, "spawnSync").mockImplementation(((...args: Parameters<typeof spawnSync>) => {
                const result = realSpawn(...args);
                const argv = gitArguments(args[1]);
                const options = args[2] as { cwd?: string; env?: NodeJS.ProcessEnv } | undefined;
                if (argv[0] === "config" && argv.includes("--blob") && argv.includes(":.gitmodules")
                    && targetsWorkspaceInventory(options)) {
                    storageDeclarationObserved = true;
                }
                if (swapped && argv[0] === "worktree" && argv[1] === "list"
                    && options?.env?.GIT_DIR === join(foreign, ".git")) foreignRegistryCompleted = true;
                return result;
            }) as typeof spawnSync);
            const read = vi.spyOn(filesystem, "readFileSync").mockImplementation(((...args: Parameters<typeof readFileSync>) => {
                const contents = realRead(...args);
                if (String(args[0]) === sourceGit && storageDeclarationObserved && !swapped) {
                    // The storage check sees A; the old path-based inner capture next sees B.
                    overwriteGitFixtureFile(sourceGit, replacement);
                    swapped = true;
                } else if (String(args[0]) === sourceGit && foreignRegistryCompleted && !restoredInsideValidation) {
                    // Return B to its own inner assertion, but leave A for the outer assertion.
                    overwriteGitFixtureFile(sourceGit, original);
                    restoredInsideValidation = true;
                }
                return contents;
            }) as typeof readFileSync);
            syncBuiltinESMExports();
            try {
                expect(() => isWorktreeWorkspace(workspacePath)).toThrow(/owned|source|metadata/);
                expect(storageDeclarationObserved).toBe(true);
                expect(swapped, "the race occurs after A's storage qualification").toBe(true);
            } finally {
                read.mockRestore();
                spawn.mockRestore();
                syncBuiltinESMExports();
                overwriteGitFixtureFile(sourceGit, original);
            }
            expect(capture(), "refusal retains both repositories' metadata, registrations, and working files").toEqual(before);
        });

        it("binds absorbed child storage to the captured parent when a native lookup briefly observes another parent", () => {
            git(sourceSubmodule, ["worktree", "remove", "--force", workspaceSubmodule]);
            const foreignParent = join(tmpDir, "foreign-storage-root");
            initRepo(foreignParent);
            git(foreignParent, ["-c", "protocol.file.allow=always", "submodule", "add",
                join(tmpDir, "source-inventory-origin"), childPath]);
            const foreignModule = join(foreignParent, ...childPath.split("/"));
            git(foreignModule, ["worktree", "add", "-b", "foreign-parent-race", workspaceSubmodule]);
            const foreignGit = join(foreignParent, ".git");
            const foreignModuleGit = resolve(foreignModule, git(foreignModule, ["rev-parse", "--git-dir"]).trim());
            overwriteGitFixtureFile(join(sourceSubmodule, ".git"), `gitdir: ${foreignModuleGit}\n`);
            writeFileSync(join(workspaceSubmodule, "untracked.txt"), "foreign parent race work\n");
            expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
            const before = capture();
            const parentGit = join(sourcePath, ".git");
            const heldParentGit = join(sourcePath, ".git-held-for-race");
            const realSpawn = childProcess.spawnSync;
            let mutableLookupDispatched = false;
            const spawn = vi.spyOn(childProcess, "spawnSync").mockImplementation(((...args: Parameters<typeof spawnSync>) => {
                const argv = gitArguments(args[1]);
                const options = args[2] as { cwd?: string } | undefined;
                if (argv[0] !== "rev-parse" || argv[1] !== "--git-dir" || options?.cwd !== sourcePath) {
                    return realSpawn(...args);
                }
                mutableLookupDispatched = true;
                renameSync(parentGit, heldParentGit);
                try {
                    writeFileSync(parentGit, `gitdir: ${foreignGit}\n`);
                    const result = realSpawn(...args);
                    expect(result.status, String(result.stderr)).toBe(0);
                    expect(resolve(sourcePath, String(result.stdout).trim())).toBe(foreignGit);
                    return result;
                } finally {
                    rmSync(parentGit, { force: true });
                    renameSync(heldParentGit, parentGit);
                }
            }) as typeof spawnSync);
            syncBuiltinESMExports();
            try {
                let outcome: unknown;
                try { outcome = isWorktreeWorkspace(workspacePath); }
                catch (error) { outcome = error; }
                expect(outcome, `mutable parent lookup dispatched: ${mutableLookupDispatched}`).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch(/owned|source|metadata/);
            } finally {
                spawn.mockRestore();
                syncBuiltinESMExports();
            }
            expect(capture(), "the original parent, foreign storage, and both registrations remain unchanged").toEqual(before);
        });

        function foreignRegisteredCandidate(name: string) {
            const sourceGit = join(sourceSubmodule, ".git");
            const original = readFileSync(sourceGit, "utf-8");
            git(sourceSubmodule, ["worktree", "remove", "--force", workspaceSubmodule]);
            const foreign = join(tmpDir, name);
            initRepo(foreign);
            git(foreign, ["worktree", "add", "-b", name, workspaceSubmodule]);
            const replacement = `gitdir: ${join(foreign, ".git")}\n`;
            overwriteGitFixtureFile(sourceGit, replacement);
            writeFileSync(join(workspaceSubmodule, "untracked.txt"), "foreign working data\n");
            expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);
            return { sourceGit, original, replacement, foreign };
        }

        it("does not reclassify a captured foreign Git file as an ordinary repository during a transient lstat", () => {
            const { sourceGit } = foreignRegisteredCandidate("foreign-kind-race");
            const heldGit = join(sourceSubmodule, ".git-held-for-kind-race");
            const before = capture();
            const realStat = filesystem.lstatSync;
            let ordinaryReads = 0;
            let directoryObserved = false;
            const stat = vi.spyOn(filesystem, "lstatSync").mockImplementation(((...args: Parameters<typeof lstatSync>) => {
                if (String(args[0]) === sourceGit && !(args[1] as { bigint?: boolean } | undefined)?.bigint
                    && ++ordinaryReads === 2) {
                    renameSync(sourceGit, heldGit);
                    try {
                        mkdirSync(sourceGit);
                        directoryObserved = true;
                        return realStat(...args);
                    } finally {
                        rmSync(sourceGit, { recursive: true, force: true });
                        renameSync(heldGit, sourceGit);
                    }
                }
                return realStat(...args);
            }) as typeof lstatSync);
            syncBuiltinESMExports();
            try {
                let outcome: unknown;
                try { outcome = isWorktreeWorkspace(workspacePath); }
                catch (error) { outcome = error; }
                expect(outcome, `fresh classification observed directory: ${directoryObserved}`).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch(/owned|source|metadata/);
            } finally {
                stat.mockRestore();
                syncBuiltinESMExports();
            }
            expect(capture()).toEqual(before);
        });

        it("does not qualify captured foreign storage with a temporary legitimate Git file read", () => {
            const { sourceGit, original, replacement } = foreignRegisteredCandidate("foreign-storage-read-race");
            const before = capture();
            const realRead = filesystem.readFileSync;
            const realSpawn = childProcess.spawnSync;
            let declarationObserved = false;
            let legitimateStorageRead = false;
            const spawn = vi.spyOn(childProcess, "spawnSync").mockImplementation(((...args: Parameters<typeof spawnSync>) => {
                const result = realSpawn(...args);
                const argv = gitArguments(args[1]);
                const options = args[2] as { cwd?: string } | undefined;
                if (argv[0] === "config" && argv.includes(":.gitmodules") && options?.cwd === workspacePath) {
                    declarationObserved = true;
                }
                return result;
            }) as typeof spawnSync);
            const read = vi.spyOn(filesystem, "readFileSync").mockImplementation(((...args: Parameters<typeof readFileSync>) => {
                if (String(args[0]) === sourceGit && declarationObserved && !legitimateStorageRead) {
                    overwriteGitFixtureFile(sourceGit, original);
                    try {
                        legitimateStorageRead = true;
                        return realRead(...args);
                    } finally {
                        overwriteGitFixtureFile(sourceGit, replacement);
                    }
                }
                return realRead(...args);
            }) as typeof readFileSync);
            syncBuiltinESMExports();
            try {
                let outcome: unknown;
                try { outcome = isWorktreeWorkspace(workspacePath); }
                catch (error) { outcome = error; }
                expect(outcome, `fresh storage read observed legitimate bytes: ${legitimateStorageRead}`).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch(/owned|source|metadata/);
            } finally {
                read.mockRestore();
                spawn.mockRestore();
                syncBuiltinESMExports();
                overwriteGitFixtureFile(sourceGit, replacement);
            }
            expect(capture()).toEqual(before);
        });

        it("does not accept a checked module directory replaced by a foreign symlink during path comparison", context => {
            const { foreign } = foreignRegisteredCandidate("foreign-module-path-race");
            const expected = join(sourcePath, ".git", "modules", ...childPath.split("/"));
            const foreignGit = join(foreign, ".git");
            const held = join(dirname(expected), "module-held-for-race");
            const preparedLink = join(tmpDir, "prepared-module-link");
            try { directorySymlink(foreignGit, preparedLink); }
            catch (error) {
                if (process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) {
                    context.skip("native directory link creation is unavailable");
                    return;
                }
                throw error;
            }
            const before = capture();
            const realPath = filesystem.realpathSync;
            const nativePath = realPath.native;
            let checkedExpected = false;
            let swapped = false;
            let comparisonSwapped = false;
            const restore = () => {
                if (!swapped) return;
                renameSync(expected, preparedLink);
                renameSync(held, expected);
                swapped = false;
            };
            const path = vi.spyOn(filesystem, "realpathSync").mockImplementation(((...args: Parameters<typeof realpathSync>) => {
                if (String(args[0]) === foreignGit && checkedExpected && !comparisonSwapped) {
                    renameSync(expected, held);
                    try { renameSync(preparedLink, expected); }
                    catch (error) { renameSync(held, expected); throw error; }
                    swapped = true;
                    comparisonSwapped = true;
                }
                try {
                    const result = realPath(...args);
                    if (String(args[0]) === expected && !swapped) checkedExpected = true;
                    return result;
                } finally {
                    if (String(args[0]) === expected && swapped) restore();
                }
            }) as typeof realpathSync);
            Object.assign(path, { native: (...args: Parameters<typeof realpathSync.native>) => {
                const result = nativePath(...args);
                if (String(args[0]) === expected) checkedExpected = true;
                return result;
            } });
            syncBuiltinESMExports();
            try {
                let outcome: unknown;
                try { outcome = isWorktreeWorkspace(workspacePath); }
                catch (error) { outcome = error; }
                expect(outcome, `final comparison observed swapped module: ${comparisonSwapped}`).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch(/owned|source|metadata/);
            } finally {
                path.mockRestore();
                syncBuiltinESMExports();
                restore();
            }
            expect(capture()).toEqual(before);
        });

        it("does not grant foreign source-worktree authority from a briefly registered root Git file", () => {
            git(sourceSubmodule, ["worktree", "remove", "--force", workspaceSubmodule]);
            rmSync(sourceSubmodule, { recursive: true, force: true });
            const foreignChild = join(tmpDir, "foreign-child-registry");
            initRepo(foreignChild);
            git(foreignChild, ["worktree", "add", "-b", "foreign-source-node", sourceSubmodule]);
            git(foreignChild, ["worktree", "add", "-b", "foreign-workspace-node", workspaceSubmodule]);
            expect(isValidWorktree(sourceSubmodule, foreignChild)).toBe(true);
            expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);

            const foreignRoot = join(tmpDir, "foreign-root-registry");
            initRepo(foreignRoot);
            const heldSource = join(tmpDir, "source-held-for-registration");
            const parkedRoot = join(tmpDir, "parked-foreign-root");
            renameSync(sourcePath, heldSource);
            try {
                git(foreignRoot, ["worktree", "add", "-b", "foreign-root-node", sourcePath]);
                renameSync(sourcePath, parkedRoot);
            } finally {
                if (existsSync(sourcePath)) rmSync(sourcePath, { recursive: true, force: true });
                renameSync(heldSource, sourcePath);
            }
            const sourceGit = join(sourceSubmodule, ".git");
            const rootGit = join(sourcePath, ".git");
            const heldRootGit = join(sourcePath, ".git-held-for-root-kind");
            const parkedGit = join(parkedRoot, ".git");
            let swapped = false;
            const swapRoot = () => {
                renameSync(rootGit, heldRootGit);
                try { renameSync(parkedGit, rootGit); }
                catch (error) { renameSync(heldRootGit, rootGit); throw error; }
                swapped = true;
            };
            const restoreRoot = () => {
                if (!swapped) return;
                renameSync(rootGit, parkedGit);
                renameSync(heldRootGit, rootGit);
                swapped = false;
            };
            // This is a real registered root with the right backpointer, not a forged commondir.
            try {
                swapRoot();
                expect(isValidWorktree(sourcePath, foreignRoot)).toBe(true);
            } finally {
                restoreRoot();
            }
            const before = capture();
            const realRead = filesystem.readFileSync;
            const realStat = filesystem.lstatSync;
            const realSpawn = childProcess.spawnSync;
            let childMetadataReads = 0;
            let transientRootObserved = false;
            const read = vi.spyOn(filesystem, "readFileSync").mockImplementation(((...args: Parameters<typeof readFileSync>) => {
                const result = realRead(...args);
                if (String(args[0]) === sourceGit) childMetadataReads += 1;
                return result;
            }) as typeof readFileSync);
            const stat = vi.spyOn(filesystem, "lstatSync").mockImplementation(((...args: Parameters<typeof lstatSync>) => {
                if (String(args[0]) === rootGit && !(args[1] as { bigint?: boolean } | undefined)?.bigint
                    && childMetadataReads >= 2 && !transientRootObserved) {
                    swapRoot();
                    transientRootObserved = true;
                }
                return realStat(...args);
            }) as typeof lstatSync);
            const spawn = vi.spyOn(childProcess, "spawnSync").mockImplementation(((...args: Parameters<typeof spawnSync>) => {
                const result = realSpawn(...args);
                const argv = gitArguments(args[1]);
                if (swapped && argv[0] === "--git-dir" && argv[1] === join(foreignRoot, ".git")
                    && argv.includes("worktree") && argv.includes("list")) restoreRoot();
                return result;
            }) as typeof spawnSync);
            syncBuiltinESMExports();
            try {
                let outcome: unknown;
                try { outcome = isWorktreeWorkspace(workspacePath); }
                catch (error) { outcome = error; }
                expect(outcome, `fresh root classification observed registered B: ${transientRootObserved}`).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch(/owned|source|metadata/);
            } finally {
                read.mockRestore();
                stat.mockRestore();
                spawn.mockRestore();
                syncBuiltinESMExports();
                restoreRoot();
            }
            expect(capture(), "ordinary root A and both genuine foreign registrations remain unchanged").toEqual(before);
        });

        it.each(["absent", "symlink"] as const)("refuses %s same-relative source evidence", state => {
            const heldSource = join(sourcePath, "services", "held-source");
            renameSync(sourceSubmodule, heldSource);
            if (state === "symlink") directorySymlink(heldSource, sourceSubmodule);
            const before = capture();
            expect(() => isWorktreeWorkspace(workspacePath)).toThrow(/owned|source|metadata|symlink/);
            expect(() => assertWorkspaceReady(workspacePath, spawnSync, sourcePath)).toThrow(/owned|source|metadata|symlink/);
            expect(() => assertWorkspaceReady(workspacePath)).toThrow(/owned|source|metadata|symlink/);
            expect(capture()).toEqual(before);
        });

        it("does not use the fallback to admit an untracked child hidden only from source discovery", () => {
            const sourceChild = join(sourcePath, "untracked-child");
            const child = join(workspacePath, "untracked-child");
            initRepo(sourceChild);
            writeFileSync(join(sourcePath, ".gitignore"), "untracked-child/\n");
            git(sourceChild, ["worktree", "add", "-b", "untracked-child", child]);
            expect(isValidWorktree(child, sourceChild)).toBe(true);
            expect(git(workspacePath, ["ls-files", "--stage", "--", "untracked-child"])).toBe("");
            const index = resolve(workspacePath, git(workspacePath, ["rev-parse", "--git-path", "index"]).trim());
            const untrackedIndex = readFileSync(index);
            let trackedIndex = untrackedIndex;
            try {
                const head = git(sourceChild, ["rev-parse", "HEAD"]).trim();
                git(workspacePath, ["update-index", "--add", "--cacheinfo", `160000,${head},untracked-child`]);
                trackedIndex = readFileSync(index);
            } finally {
                overwriteGitFixtureFile(index, untrackedIndex);
            }
            const adminDirectory = dirname(index);
            const replacementAdmin = join(tmpDir, "replacement-workspace-admin");
            const heldAdmin = join(tmpDir, "held-workspace-admin");
            cpSync(adminDirectory, replacementAdmin, { recursive: true });
            overwriteGitFixtureFile(join(replacementAdmin, "index"), trackedIndex);
            const before = capture();
            expect(() => isWorktreeWorkspace(workspacePath)).toThrow(/owned|source|metadata/);
            expect(() => assertWorkspaceReady(workspacePath, spawnSync, sourcePath)).toThrow(/owned|source|metadata/);
            expect(() => assertWorkspaceReady(workspacePath)).toThrow(/owned|source|metadata/);
            for (const boundary of ["index bytes", "administrative directory"] as const) {
                const realSpawn = childProcess.spawnSync;
                const originalIndexStat = lstatSync(index, { bigint: true });
                let indexExposedDuringQuery = false;
                const privatePaths = new Set<string>();
                const spawn = vi.spyOn(childProcess, "spawnSync").mockImplementation(((...args: Parameters<typeof spawnSync>) => {
                    const argv = gitArguments(args[1]);
                    const options = args[2] as { cwd?: string; env?: NodeJS.ProcessEnv } | undefined;
                    if (args[0] !== "git" || argv[0] !== "ls-files" || !argv.includes(":(literal)untracked-child")) {
                        return realSpawn(...args);
                    }
                    if (!targetsWorkspaceInventory(options)) return realSpawn(...args);
                    for (const selected of [options?.env?.GIT_DIR, options?.env?.GIT_INDEX_FILE]) {
                        if (selected && ![adminDirectory, index, join(sourcePath, ".git")].includes(resolve(selected))) {
                            privatePaths.add(resolve(selected));
                        }
                    }
                    if (boundary === "index bytes") overwriteGitFixtureFile(index, trackedIndex);
                    else {
                        renameSync(adminDirectory, heldAdmin);
                        try { renameSync(replacementAdmin, adminDirectory); }
                        catch (error) { renameSync(heldAdmin, adminDirectory); throw error; }
                    }
                    try {
                        indexExposedDuringQuery = true;
                        return realSpawn(...args);
                    } finally {
                        if (boundary === "index bytes") overwriteGitFixtureFile(index, untrackedIndex);
                        else {
                            renameSync(adminDirectory, replacementAdmin);
                            renameSync(heldAdmin, adminDirectory);
                        }
                    }
                }) as typeof spawnSync);
                syncBuiltinESMExports();
                try {
                    let outcome: unknown;
                    try { outcome = isWorktreeWorkspace(workspacePath); }
                    catch (error) { outcome = error; }
                    expect(outcome, `${boundary} exposed only during membership query: ${indexExposedDuringQuery}`).toBeInstanceOf(Error);
                    expect((outcome as Error).message).toMatch(/owned|source|metadata/);
                } finally {
                    spawn.mockRestore();
                    syncBuiltinESMExports();
                    if (boundary === "index bytes") overwriteGitFixtureFile(index, untrackedIndex);
                }
                if (boundary === "administrative directory") {
                    const current = lstatSync(index, { bigint: true });
                    expect([current.ino, current.mtimeNs, current.ctimeNs])
                        .toEqual([originalIndexStat.ino, originalIndexStat.mtimeNs, originalIndexStat.ctimeNs]);
                }
                for (const path of privatePaths) expect(existsSync(path), `private Git inventory was retained: ${path}`).toBe(false);
                expect(capture()).toEqual(before);
            }
            expect(git(workspacePath, ["ls-files", "--stage", "--", "untracked-child"])).toBe("");
            expect(capture()).toEqual(before);
        });

        it.skipIf(process.platform !== "win32")("admits alternate native Windows case spelling without rewriting metadata", context => {
            const sourceAlias = join(dirname(sourcePath), basename(sourcePath).toUpperCase());
            const workspaceAlias = join(dirname(workspacePath), basename(workspacePath).toUpperCase());
            if (!existsSync(sourceAlias) || !existsSync(workspaceAlias)) context.skip();
            expect(statSync(workspaceAlias).ino).toBe(statSync(workspacePath).ino);
            const before = capture();
            expect(isWorktreeWorkspace(workspaceAlias)).toBe(true);
            expect(() => assertWorkspaceReady(workspaceAlias, spawnSync, sourceAlias)).not.toThrow();
            expect(() => assertWorkspaceReady(workspaceAlias)).not.toThrow();
            expect(capture()).toEqual(before);
        });
    });

    it("projects source Gitlinks added after an ignored workspace was created", () => {
        const sourcePath = join(tmpDir, "PAY");
        initRepo(sourcePath);
        const repositoryNames = ["pay-api", "pay-webapp"];
        for (const name of repositoryNames) {
            initRepo(join(sourcePath, name));
        }
        writeFileSync(
            join(sourcePath, ".gitignore"),
            `${repositoryNames.map((name) => `${name}/`).join("\n")}\n`,
        );
        expect(spawnSync(
            "git",
            ["add", ".gitignore"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(spawnSync(
            "git",
            ["commit", "-m", "ignore nested repositories"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);

        const result = createWorkspace(sourcePath, "DEV-208-1");
        writeFileSync(join(sourcePath, ".gitignore"), "");
        expect(spawnSync(
            "git",
            ["add", ".gitignore"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        for (const name of repositoryNames) {
            const repository = join(sourcePath, name);
            const head = spawnSync(
                "git",
                ["rev-parse", "HEAD"],
                { cwd: repository, encoding: "utf-8", stdio: "pipe" },
            ).stdout.trim();
            const tracked = spawnSync(
                "git",
                ["update-index", "--add", "--cacheinfo", `160000,${head},${name}`],
                { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
            );
            expect(tracked.status, tracked.stderr).toBe(0);
        }
        expect(spawnSync(
            "git",
            ["commit", "-m", "register nested repositories"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);

        const repaired = repairWorkspace(
            sourcePath,
            result.workspacePath,
            "DEV-208-1",
        );
        expect(repaired.map(({ name }) => name).sort()).toEqual(repositoryNames);
        for (const name of repositoryNames) {
            expect(spawnSync(
                "git",
                ["check-ignore", "-q", name],
                { cwd: result.workspacePath, stdio: "pipe" },
            ).status).toBe(0);
            expect(spawnSync(
                "git",
                ["ls-files", "--stage", "--", name],
                { cwd: result.workspacePath, encoding: "utf-8", stdio: "pipe" },
            ).stdout).toBe("");
            expect(isValidWorktree(
                join(result.workspacePath, name),
                join(sourcePath, name),
            )).toBe(true);
        }

        const containerWorkspace = "/project/PAY--DEV-208-1";
        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            containerWorkspace,
        );
        for (const name of repositoryNames) {
            const sourceCommonDirectory = resolve(
                join(sourcePath, name),
                spawnSync(
                    "git",
                    ["rev-parse", "--git-common-dir"],
                    {
                        cwd: join(sourcePath, name),
                        encoding: "utf-8",
                        stdio: "pipe",
                    },
                ).stdout.trim(),
            );
            expect(mounts).toContainEqual(expect.objectContaining({
                hostPath: sourceCommonDirectory,
                containerPath: `/project/PAY/${name}/.git`,
            }));
        }
    });

    it("does not project a formerly ignored repository without a source Gitlink", () => {
        const sourcePath = join(tmpDir, "untracked-source");
        const nestedName = "pay-api";
        initRepo(sourcePath);
        initRepo(join(sourcePath, nestedName));
        writeFileSync(join(sourcePath, ".gitignore"), `${nestedName}/\n`);
        expect(spawnSync(
            "git",
            ["add", ".gitignore"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(spawnSync(
            "git",
            ["commit", "-m", "ignore nested repository"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);

        const result = createWorkspace(sourcePath, "stale-ignore");
        writeFileSync(join(sourcePath, ".gitignore"), "");
        expect(spawnSync(
            "git",
            ["add", ".gitignore"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(spawnSync(
            "git",
            ["commit", "-m", "stop ignoring nested repository"],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);
        expect(repairWorkspace(
            sourcePath,
            result.workspacePath,
            "stale-ignore",
        ).map(({ name }) => name)).toContain(nestedName);

        const nestedCommonDirectory = join(sourcePath, nestedName, ".git");
        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            "/project/untracked-source--stale-ignore",
        );
        expect(mounts.some(({ hostPath }) => (
            hostPath === nestedCommonDirectory
        ))).toBe(false);
    });

    it.skipIf(process.platform === "win32")("rejects a Gitlink index swapped during source inventory", () => {
        const sourcePath = join(tmpDir, "inventory-race-source");
        const replacementPath = join(tmpDir, "inventory-race-replacement");
        const nestedName = "pay-api";
        initRepo(sourcePath);
        initRepo(join(sourcePath, nestedName));
        writeFileSync(join(sourcePath, ".gitignore"), `${nestedName}/\n`);
        spawnSync("git", ["add", ".gitignore"], {
            cwd: sourcePath,
            stdio: "pipe",
        });
        spawnSync("git", ["commit", "-m", "ignore nested repository"], {
            cwd: sourcePath,
            stdio: "pipe",
        });
        const result = createWorkspace(sourcePath, "inventory-race");

        initRepo(replacementPath);
        initRepo(join(replacementPath, nestedName));
        const replacementHead = spawnSync(
            "git",
            ["rev-parse", "HEAD"],
            {
                cwd: join(replacementPath, nestedName),
                encoding: "utf-8",
                stdio: "pipe",
            },
        ).stdout.trim();
        expect(spawnSync(
            "git",
            [
                "update-index",
                "--add",
                "--cacheinfo",
                `160000,${replacementHead},${nestedName}`,
            ],
            { cwd: replacementPath, encoding: "utf-8", stdio: "pipe" },
        ).status).toBe(0);

        let observed: unknown;
        try {
            withGitIndexSwap(
                join(sourcePath, ".git", "index"),
                join(replacementPath, ".git", "index"),
                () => getWorktreeGitMounts(
                    result.workspacePath,
                    true,
                    "/project/inventory-race-source--inventory-race",
                ),
            );
        } catch (error) {
            observed = error;
        }
        expect(observed).toBeInstanceOf(Error);
        expect((observed as Error & { cause?: Error }).cause?.message)
            .toContain("Tracked Git link inventory changed during inspection");
    });

    it("projects old-form embedded tracked submodule worktree metadata", () => {
        const sourcePath = join(tmpDir, "old-form-source");
        const origin = join(tmpDir, "old-form-origin");
        initRepo(sourcePath);
        initRepo(origin);
        const added = spawnSync(
            "git",
            [
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                origin,
                "services/catchy-api",
            ],
            { cwd: sourcePath, encoding: "utf-8", stdio: "pipe" },
        );
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], {
            cwd: sourcePath,
            stdio: "pipe",
        });
        const sourceSubmodule = join(sourcePath, "services", "catchy-api");
        const absorbedGitFile = join(sourceSubmodule, ".git");
        const absorbedPointer = readFileSync(absorbedGitFile, "utf-8")
            .trim()
            .replace(/^gitdir:\s*/, "");
        const absorbedDirectory = resolve(sourceSubmodule, absorbedPointer);
        rmSync(absorbedGitFile);
        renameSync(absorbedDirectory, absorbedGitFile);
        spawnSync("git", ["config", "--file", join(absorbedGitFile, "config"), "--unset-all", "core.worktree"], {
            cwd: sourcePath,
            stdio: "pipe",
        });

        const result = createWorkspace(sourcePath, "old-form-mounts");
        const workspaceSubmodule = join(
            result.workspacePath,
            "services",
            "catchy-api",
        );
        expect(isValidWorktree(workspaceSubmodule, sourceSubmodule)).toBe(true);

        const mounts = getWorktreeGitMounts(
            result.workspacePath,
            true,
            "/project/old-form-source--old-form-mounts",
        );
        expect(mounts.some(({ hostPath }) => (
            hostPath === join(sourceSubmodule, ".git")
        ))).toBe(true);
        expect(readFileSync(join(workspaceSubmodule, ".git"), "utf-8"))
            .not.toMatch(/[A-Za-z]:[\\/]/);
        const managementDirectory = resolve(
            workspaceSubmodule,
            readFileSync(join(workspaceSubmodule, ".git"), "utf-8")
                .trim()
                .replace(/^gitdir:\s*/, ""),
        );
        expect(resolve(
            readFileSync(join(managementDirectory, "gitdir"), "utf-8").trim(),
        )).toBe(join(workspaceSubmodule, ".git"));
        const compatibilityMount = mounts.find(({ hostPath, containerPath }) => (
            containerPath.endsWith("/gitdir")
            && readFileSync(hostPath, "utf-8")
            === "/project/old-form-source--old-form-mounts/services/catchy-api/.git\n"
        ));
        expect(compatibilityMount).toBeDefined();
    });

    it("normalizes Windows nested worktree forward pointers", () => {
        const workspaceGitDirectory =
            "C:\\work\\catchy-secrets--kjkim2\\services\\catchy-api";
        const managementDirectory =
            "C:\\work\\catchy-secrets\\services\\catchy-api\\.git\\worktrees\\catchy-api";

        const forwardPointer = portableWorktreeGitDirectory(
            workspaceGitDirectory,
            managementDirectory,
            "win32",
        );

        expect(forwardPointer).toBe(
            "../../../catchy-secrets/services/catchy-api/.git/worktrees/catchy-api",
        );
        expect(forwardPointer).not.toMatch(/[A-Za-z]:[\\/]/);
    });

    it("uses unique compatibility mounts for non-ignored nested repositories with duplicate basenames", () => {
        const sourcePath = join(tmpDir, "duplicate-basename-source");
        initRepo(sourcePath);
        initRepo(join(sourcePath, "api"));
        initRepo(join(sourcePath, "api", "api"));
        const result = createWorkspace(sourcePath, "duplicate-api");

        const mounts = getWorktreeGitMounts(result.workspacePath, true);

        expect(mounts.some(({ containerPath }) => (
            containerPath === "/project/api/.git"
        ))).toBe(true);
        expect(mounts.some(({ containerPath }) => (
            containerPath === "/project/api/api/.git"
        ))).toBe(true);
    });

    it("rejects mount metadata copied from a different registered worktree", () => {
        const repoPath = join(tmpDir, "source-forged");
        const target = join(tmpDir, "target");
        const foreign = join(tmpDir, "foreign");
        initRepo(repoPath);
        spawnSync("git", ["worktree", "add", "-b", "target", target], {
            cwd: repoPath,
            stdio: "pipe",
        });
        spawnSync("git", ["worktree", "add", "-b", "foreign", foreign], {
            cwd: repoPath,
            stdio: "pipe",
        });
        overwriteGitFixtureFile(join(target, ".git"), readFileSync(join(foreign, ".git"), "utf-8"));

        expect(() => getWorktreeGitMounts(target, true))
            .toThrow(/worktree metadata is invalid|ownership could not be verified/i);
    });

    it("excludes ignored nested git repo mounts", () => {
        const repoPath = join(tmpDir, "parent");
        initRepo(repoPath);

        // Create nested git repo
        const nestedPath = join(repoPath, "nested-repo");
        initRepo(nestedPath);

        // Gitignore the nested repo in parent
        writeFileSync(join(repoPath, ".gitignore"), "nested-repo/\n");
        spawnSync("git", ["add", ".gitignore"], { cwd: repoPath, stdio: "pipe" });
        spawnSync("git", ["commit", "-m", "ignore nested"], { cwd: repoPath, stdio: "pipe" });

        const wtPath = createWorkspace(repoPath, "feat").workspacePath;

        const mounts = getWorktreeGitMounts(
            wtPath,
            true,
            "/project/parent--feat-id",
        );

        // Should have mounts for parent .git
        const parentGitDir = join(repoPath, ".git");
        expect(mounts.some((m) => m.hostPath === parentGitDir)).toBe(true);

        // Ignored nested repositories remain outside CCC workspace management.
        const nestedGitDir = join(nestedPath, ".git");
        expect(mounts.some((m) => m.hostPath === nestedGitDir)).toBe(false);

        expect(mounts.some((m) => m.containerPath === "/project/parent/nested-repo/.git")).toBe(false);
        expect(mounts.every((mount) => (
            mount.containerPath.startsWith("/")
            && !/[A-Za-z]:[\\/]/.test(mount.containerPath)
        ))).toBe(true);
    });

    it("rejects different non-ignored Git sources targeting the same container path", () => {
        const repoPath = join(tmpDir, "same-name");
        initRepo(repoPath);
        const nestedPath = join(repoPath, "same-name");
        initRepo(nestedPath);
        const wtPath = createWorkspace(repoPath, "mount-conflict").workspacePath;

        expect(() => getWorktreeGitMounts(
            wtPath,
            true,
            "/project/same-name--mount-conflict-id",
        )).toThrow("Conflicting Git mount sources target '/project/same-name/.git'");
    });

    it("deduplicates identical mounts", () => {
        const repoPath = join(tmpDir, "dedup");
        initRepo(repoPath);

        const wtPath = join(tmpDir, "dedup--feat");
        spawnSync("git", ["worktree", "add", "-b", "feat", wtPath], {
            cwd: repoPath,
            stdio: "pipe",
        });

        const mounts = getWorktreeGitMounts(wtPath);
        const keys = mounts.map((m) => `${m.hostPath}:${m.containerPath}`);
        const uniqueKeys = new Set(keys);
        expect(keys.length).toBe(uniqueKeys.size);
    });
});

// The workspace was created inside the container and is now being opened on the host, or the
// reverse. The source repository is the same directory on both sides, so it keeps ONE worktree
// registration — recorded against the path the side that created it could see. Reading that
// path correctly was the previous fix; this one is about the registration still holding the
// branch, which is what made every repair attempt fail and left the workspace unopenable.
describe("a worktree registered on the other side of the container boundary", () => {
    const CONTAINER_PATH = "/project/catchy-secrets-415bfb4fdb76/services/api";
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-container-split-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function workspaceWithSubmodule(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, branch).workspacePath;
        const submodule = join(src, "services", "api");
        const nested = join(workspacePath, "services", "api");
        expect(isValidWorktree(nested, submodule), "fixture precondition").toBe(true);
        return { src, submodule, workspacePath, nested };
    }

    /** The one file that differs between the two sides of the boundary. */
    function registrationGitdirFile(src: string): string {
        const worktrees = join(src, ".git", "modules", "services", "api", "worktrees");
        const names = readdirSync(worktrees);
        expect(names, "exactly one registration to rewrite").toHaveLength(1);
        return join(worktrees, names[0], "gitdir");
    }

    function captureStderr<T>(run: () => T): { value: T; notice: string } {
        const chunks: string[] = [];
        const original = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        try {
            return { value: run(), notice: chunks.join("") };
        } finally {
            process.stderr.write = original;
        }
    }

    it("repairs past the registration, and keeps the work sitting at the path", () => {
        const { src, submodule, workspacePath, nested } = workspaceWithSubmodule("feature-x");
        writeFileSync(registrationGitdirFile(src), `${CONTAINER_PATH}/.git\n`);
        writeFileSync(join(nested, "WORK.txt"), "uncommitted work");

        // git's own refusal, pinned so this test records WHY repair used to fail rather than
        // only that it now does not. `worktree add` does not prune the stale entry on its way
        // past — asserted below, because if it did, the repair under test would succeed for a
        // reason that has nothing to do with the change.
        const refusal = spawnSync("git", ["worktree", "add", join(root, "probe"), "feature-x"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        });
        expect(refusal.status, "the branch is held by the container-side registration").not.toBe(0);
        expect(refusal.stderr).toContain("is already used by worktree at");
        expect(spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        }).stdout, "and the registration survived the probe").toContain(CONTAINER_PATH);

        const broken = detectBrokenWorktrees(src, workspacePath);
        expect(broken.map((entry) => entry.name)).toEqual(["services/api"]);

        const fixed = fixBrokenWorktree(src, workspacePath, "services/api", "feature-x", true);
        expect(fixed, "repair returned null on every attempt on the operator's host").not.toBeNull();
        expect(isValidWorktree(nested, submodule), "and now it is a real worktree").toBe(true);
        expect(readFileSync(join(nested, "WORK.txt"), "utf-8")).toBe("uncommitted work");
        expect(() => getWorktreeGitMounts(workspacePath, true, "/project/checkout")).not.toThrow();
    });

    it.skipIf(process.platform !== "win32")(
        "accepts an alternate Windows case for a nested worktree mount",
        (context) => {
            const { src, workspacePath, nested } = workspaceWithSubmodule("case-nested-mount");
            const alternateGitFile = join(
                dirname(workspacePath),
                basename(workspacePath).toUpperCase(),
                "services", "api", ".git",
            );
            if (!existsSync(alternateGitFile)
                || statSync(alternateGitFile).ino !== statSync(join(nested, ".git")).ino) {
                context.skip();
            }
            writeFileSync(
                registrationGitdirFile(src),
                `${portableWorktreeBackpointer(alternateGitFile)}\n`,
            );

            expect(() => getWorktreeGitMounts(workspacePath, true, "/project/checkout")).not.toThrow();
        },
    );

    it("opens the workspace when the repair is declined, which is what the NOTE promised", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("feature-y");
        writeFileSync(registrationGitdirFile(src), `${CONTAINER_PATH}/.git\n`);

        // The operator answering `N` at the repair prompt, or a repair that fails for a reason
        // nobody has seen yet. Either way `ccc` printed a NOTE saying the repository is "left
        // as ordinary files" and then exited — the fifth site of that abort.
        const { notice } = captureStderr(() => {
            expect(() => getWorktreeGitMounts(workspacePath, true, "/project/checkout")).not.toThrow();
        });

        expect(notice, "the path git recorded, not the first missing component of the walk")
            .toContain(CONTAINER_PATH);
        expect(notice, "and the promise the run then has to keep")
            .toContain("left as ordinary");
        // On both sides of the flag. "It is left as ordinary files" described the scan's
        // decision and was false about the run: `ccc rm -f` prints this line and then deletes
        // those files. Same defect as the sibling NOTE's "will not delete it".
        expect(notice, "including what -f then does to them")
            .toContain("`ccc rm -f` deletes along with the workspace");
        // And the caveat, asserted rather than left to a line count. The only thing holding
        // it in place was the escaping test's assertion on how many lines this NOTE has, so
        // a reword to the OPPOSITE meaning — "and there is nothing you can do about that" —
        // kept the same two lines and shipped green. The repair prompt three lines below can
        // make -f moot, which is the whole point of the sentence.
        expect(notice, "and that the repair prompt below can make -f unnecessary")
            // Not the full sentence: it wraps, and an assertion that spans a line break breaks
            // on rewrap rather than on meaning.
            .toContain("unless you repair");
        expect(existsSync(join(nested, "init.txt")), "ordinary files, still there").toBe(true);
    });

    it("still aborts when the metadata is invalid for any other reason", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("feature-w");
        // Reachable, well-formed, and pointing at a different repository: a real ownership
        // failure, not a container ghost. Narrowing the abort must not have widened into this.
        const foreign = join(root, "foreign");
        initRepo(foreign);
        rmSync(join(nested, ".git"));
        writeFileSync(join(nested, ".git"), `gitdir: ${join(foreign, ".git")}\n`);

        // Which of the strict refusals fires is not the point and is not pinned; that it
        // refuses at all is. Had the narrowing above widened by one condition, this returns
        // mounts for a workspace whose nested `.git` names an unrelated repository.
        let refused = "";
        try {
            getWorktreeGitMounts(workspacePath, true, src);
        } catch (error) {
            refused = (error as Error).message;
        }
        expect(refused, "a reachable gitlink into a foreign repository is a real failure")
            .not.toBe("");
        expect(refused, "and the refusal has to name the path").toContain(nested);
    });

    it("leaves a registration it can reach alone, and says why the repair failed", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("feature-z");
        // Same rewrite as the first test, to a path that EXISTS. That is a live checkout of
        // the branch on this machine; displacing it would take someone's working tree.
        const elsewhere = join(root, "elsewhere");
        mkdirSync(elsewhere, { recursive: true });
        writeFileSync(join(elsewhere, ".git"), "gitdir: nowhere\n");
        const registration = registrationGitdirFile(src);
        writeFileSync(registration, `${join(elsewhere, ".git")}\n`);
        writeFileSync(join(nested, "WORK.txt"), "uncommitted work");

        const { value: fixed, notice } = captureStderr(() => fixBrokenWorktree(
            src, workspacePath, "services/api", "feature-z", true,
        ));

        expect(fixed, "a reachable registration is a real conflict").toBeNull();
        expect(readFileSync(registration, "utf-8").trim(), "and it is left exactly as it was")
            .toBe(join(elsewhere, ".git"));
        expect(notice, "the CLI's own line says only 'failed to fix (content unchanged)'")
            .toContain("Could not recreate the worktree");
        expect(notice, "git's words, not a summary of them")
            .toContain("is already used by worktree at");
        expect(readFileSync(join(nested, "WORK.txt"), "utf-8")).toBe("uncommitted work");
    });

    // The displacement is the one destructive act in this change, and "cannot be reached
    // here" is not "is not a live checkout". An unmounted removable volume or network share
    // answers ENOENT exactly the way a container path does. Git has a documented answer for
    // precisely that case — `git worktree lock`, whose manual names portable devices and
    // network shares — and ccc has to honour it, because everything a worktree keeps outside
    // its working directory lives in the entry being displaced: HEAD, the index, its
    // per-worktree refs, its reflog, an in-progress rebase.
    it("will not displace a locked registration, however unreachable it looks", () => {
        const { src, submodule, workspacePath } = workspaceWithSubmodule("feature-lock");
        const nested = join(workspacePath, "services", "api");
        const volume = join(root, "removable");
        const live = join(volume, "live");
        mkdirSync(volume, { recursive: true });
        const moved = spawnSync("git", ["worktree", "move", nested, live], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        });
        expect(moved.status, moved.stderr).toBe(0);
        // ccc writes the workspace's `.git` as a RELATIVE gitdir, so moving the directory to
        // a different depth breaks it. That is a property of this fixture, not of the code
        // under test; `git worktree repair` rewrites both back-pointers.
        spawnSync("git", ["worktree", "repair", live], { cwd: submodule, stdio: "pipe" });
        writeFileSync(join(live, "STAGED.txt"), "work that exists only there");
        spawnSync("git", ["add", "STAGED.txt"], { cwd: live, stdio: "pipe" });
        const locked = spawnSync("git", ["worktree", "lock", live], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        });
        expect(locked.status, locked.stderr).toBe(0);
        const registration = registrationGitdirFile(src);
        renameSync(volume, `${volume}.unmounted`);
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files at the workspace path");

        const fixed = fixBrokenWorktree(src, workspacePath, "services/api", "feature-lock", true);

        expect(fixed, "a locked registration is not ours to move").toBeNull();
        expect(existsSync(registration), "and its management entry is untouched").toBe(true);
        // The proof that matters is on the other side: the volume comes back intact.
        renameSync(`${volume}.unmounted`, volume);
        expect(existsSync(join(live, "STAGED.txt"))).toBe(true);
        expect(spawnSync("git", ["status", "--porcelain=v1"], {
            cwd: live, encoding: "utf-8", stdio: "pipe",
        }).stdout, "staged, not reduced to untracked").toContain("A  STAGED.txt");
    });

    // The other half of the same argument. A registration we cannot LOOK AT is not one we
    // have shown to be gone: an EACCES means the answer is unavailable, and this decides
    // whether to move someone's worktree registry entry. The narrowing to ENOENT/ENOTDIR was
    // the load-bearing claim in that decision and nothing tested it — a mutation making every
    // error read as "absent" passed the whole suite.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("will not displace a registration it merely cannot look at", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("feature-eacces");
        const blocked = join(root, "blocked");
        mkdirSync(join(blocked, "live"), { recursive: true });
        const registration = registrationGitdirFile(src);
        writeFileSync(registration, `${join(blocked, "live")}/.git\n`);
        writeFileSync(join(nested, "WORK.txt"), "uncommitted work");
        chmodSync(blocked, 0o000);
        try {
            expect(existsSync(join(blocked, "live")), "unreadable, not absent").toBe(false);

            const fixed = fixBrokenWorktree(src, workspacePath, "services/api", "feature-eacces", true);

            expect(fixed, "not knowing is not the same as knowing it is gone").toBeNull();
            expect(readFileSync(registration, "utf-8").trim(), "left exactly as it was")
                .toBe(`${join(blocked, "live")}/.git`);
            expect(readFileSync(join(nested, "WORK.txt"), "utf-8")).toBe("uncommitted work");
        } finally {
            chmodSync(blocked, 0o755);
        }
    });

    // The only shape where "nothing was found" and "nothing survived the filter" differ. The
    // workspace root is exempt from the filter, so whenever it has a `.git` FILE it is always
    // in the survivors — which means a multi-repo workspace, no git at the root, whose every
    // nested repository is unreachable, is the one arm that decides whether AC-003's "the
    // workspace still opens" holds or becomes an abort naming the wrong cause ("missing" for
    // something that was found). Counting after the filter passed the entire suite.
    it("opens a multi-repo workspace where every nested repository is unreachable", () => {
        const src = join(root, "multi-unreachable");
        mkdirSync(src, { recursive: true });
        initRepo(join(src, "repo-a"));
        expect(existsSync(join(src, ".git")), "multi-repo means no git at the root").toBe(false);
        const workspacePath = createWorkspace(src, "feature-multi").workspacePath;
        const registry = join(src, "repo-a", ".git", "worktrees");
        const names = readdirSync(registry);
        expect(names).toHaveLength(1);
        writeFileSync(join(registry, names[0], "gitdir"), `${CONTAINER_PATH}/.git\n`);

        const { value: mounts, notice } = captureStderr(
            () => getWorktreeGitMounts(workspacePath, true, src),
        );

        expect(mounts, "no mounts, because none of them can be resolved here").toEqual([]);
        expect(notice, "and the operator is told which path and why").toContain(CONTAINER_PATH);
        expect(existsSync(join(workspacePath, "repo-a", "init.txt")), "left as ordinary files")
            .toBe(true);
    });

    // The workspace the operator is actually holding when they give up and delete it. Its
    // nested `.git` names a path that cannot be resolved here, and `removeUnifiedWorkspace`
    // asked `gitLinkKind` about it without catching — so `ccc rm -f` died with `Unable to
    // inspect worktree common directory '<path>'` and exit 1, on the very workspace whose
    // no-force refusal had just told them to re-run with -f. Both sides of the flag, because
    // the refusal and the thing it advertises have to agree.
    it("refuses to remove it without -f, and names -f", () => {
        const { src, workspacePath } = workspaceWithSubmodule("feature-rm-a");
        writeFileSync(registrationGitdirFile(src), `${CONTAINER_PATH}/.git\n`);

        const refused = removeWorkspace(src, "feature-rm-a");

        expect(existsSync(workspacePath), "without -f nothing is removed").toBe(true);
        expect(refused.errors.join(" "), "and the refusal names the way through")
            .toContain("re-run with -f");
    });

    it("removes it with -f, which is what that refusal advertises", () => {
        const { src, workspacePath } = workspaceWithSubmodule("feature-rm-b");
        writeFileSync(registrationGitdirFile(src), `${CONTAINER_PATH}/.git\n`);

        const forced = removeWorkspace(src, "feature-rm-b", { force: true });

        // It used to die here: `Unable to inspect worktree common directory '<path>'`, from
        // an uncaught `gitLinkKind`, exit 1, no path the operator could act on.
        expect(forced.errors, "-f must do what the refusal said it would").toEqual([]);
        expect(existsSync(workspacePath), "the workspace is gone").toBe(false);
    });

    it("moves a displaced registration aside rather than deleting it", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("feature-keep");
        const management = dirname(registrationGitdirFile(src));
        writeFileSync(registrationGitdirFile(src), `${CONTAINER_PATH}/.git\n`);
        writeFileSync(join(nested, "WORK.txt"), "uncommitted work");

        const { value: fixed, notice } = captureStderr(() => fixBrokenWorktree(
            src, workspacePath, "services/api", "feature-keep", true,
        ));

        expect(fixed, "the repair still succeeds").not.toBeNull();
        // The name was freed and `git worktree add` took it, so what stands at `management`
        // now is the NEW entry — pointing at the workspace, not at the container path.
        expect(readFileSync(join(management, "gitdir"), "utf-8"), "the name was reused")
            .toContain(gitFixturePath(workspacePath));
        // Deleting the old contents would be a guess about a machine that cannot be looked
        // at. The entry carries the other side's HEAD, index, refs and reflog; if that path
        // ever comes back, this is the only copy of them.
        // One level ABOVE `worktrees/`, in the common git directory. Inside `worktrees/` is
        // where the machinery used to put it, and `git worktree prune` — which `git gc
        // --auto` runs on its own — deletes anything there without a gitdir file, expiry
        // window or not. The promise in the NOTE would have expired on a schedule the
        // operator neither controls nor sees.
        const registry = dirname(management);
        const commonDir = dirname(registry);
        expect(basename(registry), "the registry is what git walks").toBe("worktrees");
        expect(
            readdirSync(registry).filter((name) => name.startsWith(".ccc-worktree-quarantine-")),
            "so nothing of ours may sit inside it",
        ).toEqual([]);
        const quarantines = readdirSync(commonDir)
            .filter((name) => name.startsWith(".ccc-worktree-quarantine-"));
        expect(quarantines.length, "the contents are kept, not removed").toBeGreaterThan(0);
        expect(
            readFileSync(join(commonDir, quarantines[0], basename(management), "gitdir"), "utf-8"),
            "and what is kept is the container-side entry, intact",
        ).toContain(CONTAINER_PATH);
        // The promise, held against the command that used to break it.
        const pruned = spawnSync("git", ["worktree", "prune", "--expire", "3.months.ago"], {
            cwd: join(src, "services", "api"), encoding: "utf-8", stdio: "pipe",
        });
        expect(pruned.status, pruned.stderr).toBe(0);
        expect(
            existsSync(join(commonDir, quarantines[0], basename(management), "gitdir")),
            "`git worktree prune` — what `git gc --auto` runs — must not reach it",
        ).toBe(true);
        expect(notice, "and the operator is told where they went").toContain("moved");
        expect(notice).toContain("rather than deleted");
    });
});

// `ccc rm -f` on a workspace whose tracked submodule is a plain directory of files.
//
// The commit that made -f override the unmanaged refusal lifted ONE veto and stopped there.
// A second, force-ungated veto sat further down the same function and refused this exact
// shape — measured identical before and after that change, with a sentence
// ("worktree ownership changed before deletion") that named no path, no cause and no remedy.
// The tests that were supposed to cover it asserted only that two phrases were ABSENT from
// `errors`, which stayed true while `errors` held the second veto's message and the workspace
// stayed on disk.
describe("removeWorkspace -f on a tracked submodule path holding ordinary files", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-rm-force-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function workspaceHoldingLooseFiles(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, branch).workspacePath;
        // Tracked in the index, present on disk, no `.git`: a linked worktree that was
        // replaced by ordinary files. This is the shape the operator kept hitting.
        const nested = join(workspacePath, "services", "api");
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files the operator put here");
        return { src, workspacePath, nested };
    }

    it("removes the workspace, files and all", () => {
        const { src, workspacePath } = workspaceHoldingLooseFiles("force-loose");

        const forced = removeWorkspace(src, "force-loose", { force: true });

        // Both halves. `errors` being empty is not the claim — the claim is that the
        // directory is gone, and the assertion that was missing is exactly this one.
        expect(forced.errors, "-f must not refuse this").toEqual([]);
        expect(existsSync(workspacePath), "and the workspace must actually be gone").toBe(false);
    });

    it("refuses without -f, and the refusal says which path and how to get past it", () => {
        const { src, workspacePath, nested } = workspaceHoldingLooseFiles("keep-loose");

        const refused = removeWorkspace(src, "keep-loose");

        expect(existsSync(workspacePath), "the work survives").toBe(true);
        expect(existsSync(join(nested, "stuff.txt"))).toBe(true);
        const said = refused.errors.join(" ");
        expect(said, "the path, so the operator knows what is being protected").toContain(JSON.stringify(nested));
        expect(said, "and the way through").toContain("re-run with -f");
        // Not "worktree ownership changed before deletion". That is an invariant name, not a
        // sentence an operator can act on, and it was what this refusal used to say.
        expect(said, "in words about the workspace, not about an internal invariant")
            .toContain("tracked submodule belongs");
    });

    // Multi-repo mode keeps its own copy of the veto and it got the same force gate, but that
    // gate is not reachable for this shape: assertWorkspaceOwnership throws first, from
    // assertWorkspaceBranch, before the removal loop runs. So `ccc rm -f` here does not
    // refuse — it raises, which is worse than the refusal it replaced, and `-f` cannot get
    // past it because the assert takes no force.
    //
    // Pinned rather than fixed. Relaxing an ownership assert under -f is a separate decision
    // from "a workspace-deleting command deletes the git inside it", it is the fifth such
    // assert in this file, and the operator's repositories are submodule-shaped. This test
    // exists so the gap is a recorded fact instead of a reviewer's code-read, and so it fails
    // the day someone fixes it without noticing this promise.
    it("does not yet let -f past the ownership assert in multi-repo mode", () => {
        // A root that is NOT a git repository. The first version of this test called
        // initRepo on the root, which makes hasGitMetadata true and routes the whole thing
        // to removeUnifiedWorkspace — so it pinned unified behaviour under a multi-repo
        // name. A record of the wrong fact is worse than no record: the next reader trusts it.
        const src = join(root, "multi");
        mkdirSync(src, { recursive: true });
        initRepo(join(src, "frontend"));
        initRepo(join(src, "backend"));
        expect(existsSync(join(src, ".git")), "multi-repo means no git at the root").toBe(false);
        const workspacePath = createWorkspace(src, "force-multi").workspacePath;
        const nested = join(workspacePath, "frontend");
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files the operator put here");

        // Both sides of the flag, because the assert takes no force. `-f` alone would have
        // read as "the gate below refuses" rather than "nothing ever reaches the gate".
        for (const opts of [undefined, { force: true }]) {
            expect(() => removeWorkspace(src, "force-multi", opts))
                .toThrow("is not owned by its source repository");
        }
        expect(existsSync(workspacePath), "and nothing is lost while it refuses").toBe(true);
        expect(existsSync(join(nested, "stuff.txt"))).toBe(true);
    });
});

describe("unmanagedPathRefusal", () => {
    // Every branch, because the two assertions that pinned "-f" both happened to land on the
    // same one: stripping the advice from the others left the whole suite green.
    it("names -f in every state that has something to force past, and differs in each", () => {
        const states = ["empty", "unreadable", "content", "repository", "absent", "broken-worktree"] as const;
        const said = states.map((state) => unmanagedPathRefusal("/w/services/api", state));
        for (const [index, message] of said.entries()) {
            expect(message, `${states[index]} must name the path`)
                .toContain("/w/services/api");
            if (states[index] === "absent") {
                // Nothing is there, so there is nothing -f could delete. Offering it would be
                // a remedy the operator cannot perform.
                expect(message, "absent must not offer a way through").not.toContain("-f");
            } else if (states[index] === "unreadable") {
                // Sequential, not alternative. -f refuses an unreadable directory — `rm -rf`
                // cannot enumerate one — so "or re-run with -f" would send the operator to a
                // command that turns them back. `toContain("re-run with -f")` alone is
                // satisfied by both wordings, which is why the ordering is what is pinned.
                expect(message, "unreadable must put the chmod first").toContain(
                    "make it readable to see what is in it, then re-run with -f",
                );
            } else {
                expect(message, `${states[index]} must name the way through`)
                    .toContain("re-run with -f");
            }
        }
        // Every state distinct. `absent` used to fall through to `repository` and produce a
        // byte-identical sentence claiming a repository sits at a path with nothing at it.
        expect(new Set(said).size, "and each state must describe what is actually there")
            .toBe(states.length);
    });
});

// The remedy `workspaceRemovalFailureNote` gives, executed rather than read — in BOTH
// layouts, because three separate defects in this task shipped from being measured in one.
//
// `assertWorkspaceOwnership` raises before `removeWorkspace` can return anything, so the
// operator's whole output is one sentence and that note is the only guidance they get. The
// assertion that matters is not that the note contains the word "prune"; it is that doing
// what it says ends somewhere they can work from.
describe("the remedy for an ownership refusal, run end to end", () => {
    let root: string;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-remedy-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function git(cwd: string, ...args: string[]) {
        return spawnSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" });
    }

    /**
     * Every step the note names, in its order, and nothing else — with the steps DERIVED
     * from the note rather than hardcoded beside it. Hardcoding `[source, ...nested]` made
     * these tests prove "pruning both terminates", which is true and is the harder half, but
     * not "following the note terminates", which is what they claim. The difference showed
     * up under mutation: rewording the remedy back to "in each nested repository" — the exact
     * regression this pair exists to prevent — failed only the one-line wording test while
     * both of these still passed. Coupling by string where the whole task has been about
     * coupling by execution.
     */
    function followTheRemedy(
        note: string,
        workspacePath: string,
        source: string,
        nested: string[],
    ): void {
        rmSync(workspacePath, { recursive: true, force: true });
        const targets = note.includes("in the source repository if it is one, and in each nested")
            ? [source, ...nested]
            : note.includes("in each nested repository")
                ? nested
                : [];
        for (const repository of targets) {
            if (!existsSync(join(repository, ".git"))) continue;
            const pruned = git(repository, "worktree", "prune");
            expect(pruned.status, pruned.stderr).toBe(0);
        }
    }

    /** The operator's actual error, turned into the actual note they are shown. */
    function noteFor(run: () => unknown): string {
        let raised = "";
        try {
            run();
        } catch (error) {
            raised = (error as Error).message;
        }
        expect(raised, "removal must raise the ownership error these tests are about")
            .toContain("not owned by");
        const note = workspaceRemovalFailureNote(new Error(raised), true);
        expect(note, "and the CLI must have something to print under it").not.toBeNull();
        return note!;
    }

    it("names both the source and the nested repositories", () => {
        const note = workspaceRemovalFailureNote(
            new Error("Workspace repository 'frontend' is not owned by its source repository."),
            true,
        )!;
        // "in each nested repository" alone terminates in multi-repo and dead-ends in
        // unified, where the workspace root is itself a linked worktree of the source root
        // and nothing among the nested repositories can clear its registration.
        expect(note).toContain("in the source repository if it is one, and in each nested");
    });

    it("terminates in the unified layout", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const previous = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
        try {
            const added = spawnSync("git", [
                "-c", "protocol.file.allow=always",
                "submodule", "add", origin, "services/api",
            ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
            expect(added.status, added.stderr).toBe(0);
            spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
            const workspacePath = createWorkspace(src, "remedy-u").workspacePath;

            // A foreign repository at the tracked submodule's path: ownership cannot be
            // proven, so removal raises before it can refuse.
            const foreign = join(root, "foreign");
            initRepo(foreign);
            const nested = join(workspacePath, "services", "api");
            rmSync(nested, { recursive: true, force: true });
            cpSync(foreign, nested, { recursive: true });
            const note = noteFor(() => removeWorkspace(src, "remedy-u", { force: true }));

            followTheRemedy(note, workspacePath, src, [join(src, "services", "api")]);

            // The clause the note ends on: "or the next `ccc @<branch>` will refuse". It
            // must not, once the remedy has been followed. Before the source was named, this
            // threw `'…' is a missing but already registered worktree`.
            const again = createWorkspace(src, "remedy-u");
            expect(existsSync(again.workspacePath)).toBe(true);
        } finally {
            if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
            else process.env.GIT_ALLOW_PROTOCOL = previous;
        }
    });

    it("terminates in the multi-repo layout", () => {
        const src = join(root, "multi");
        mkdirSync(src, { recursive: true });
        initRepo(join(src, "frontend"));
        expect(existsSync(join(src, ".git")), "multi-repo means no git at the root").toBe(false);
        const workspacePath = createWorkspace(src, "remedy-m").workspacePath;
        const nested = join(workspacePath, "frontend");
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files");
        const note = noteFor(() => removeWorkspace(src, "remedy-m", { force: true }));

        // The source is not a git repository here, so pruning it is a no-op — which is why
        // naming it costs this layout nothing.
        followTheRemedy(note, workspacePath, src, [join(src, "frontend")]);

        const again = createWorkspace(src, "remedy-m");
        expect(existsSync(again.workspacePath)).toBe(true);
    });
});

describe("relayNestedRemovalError", () => {
    // Removal runs git against the quarantined copy, and the quarantine is rolled back before
    // the operator reads the line — so the one concrete noun in git's refusal was a path that
    // no longer existed, while the operator's dirty files sat somewhere else entirely.
    const real = "/w/src--feature/services/web";

    it("substitutes the operator's path for the transient quarantine path", () => {
        const said = relayNestedRemovalError("services/web", real, new Error(
            "fatal: '/w/.ccc-worktree-quarantine-6JLX1n/web' contains modified"
            + " or untracked files, use --force to delete it",
        ));
        expect(said, "the path they can actually visit").toContain(real);
        expect(said, "and not the one that is already gone")
            .not.toContain(".ccc-worktree-quarantine-");
        // git's wording is the accurate part; only the path token is replaced, and the
        // quoting around it survives so the sentence still reads as git wrote it.
        expect(said).toContain("contains modified or untracked files, use --force to delete it");
        expect(said).toContain(`'${real}'`);
    });

    it("leaves a message with no quarantine path exactly as it was", () => {
        expect(relayNestedRemovalError("services/web", real, new Error("fatal: something else")))
            .toBe("services/web: fatal: something else");
    });
});

// `ccc rm` runs its own ownership assert before calling removeWorkspace, and it was passing
// different options than removeWorkspace passes to the same function. So the CLI refused a
// workspace the library it wraps removes without complaint — measured through the real CLI:
// both `ccc rm` and `ccc rm -f` exited 1 with "Workspace repository 'services/api' is not
// owned by its source repository", while removeWorkspace(src, branch, {force:true}) on that
// same workspace returned {"removed":["src"],"errors":[]}.
//
// It also contradicted the NOTE printed on that very workspace — "`ccc rm` will not delete it
// unless you pass -f" — with -f being what had just refused, and it left the partial-removal
// state unrecoverable, since the way out of that state is `--force`.
describe("the CLI's removal assert and removeWorkspace's own", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-assert-parity-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function workspaceWithSubmodule(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, branch).workspacePath;
        return { src, workspacePath, nested: join(workspacePath, "services", "api") };
    }

    it("agree on a tracked submodule path holding ordinary files", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("parity-loose");
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files the operator put here");

        // The options src/index.ts passes on the removal path. If these two ever disagree
        // again, the CLI refuses what the library removes and the NOTE becomes a lie.
        expect(() => assertRemovableWorkspace(workspacePath, "parity-loose", src)).not.toThrow();
        expect(removeWorkspace(src, "parity-loose", { force: true }).errors).toEqual([]);
        expect(existsSync(workspacePath)).toBe(false);
    });

    it("still refuse a genuinely foreign repository at that path", () => {
        const { src, workspacePath, nested } = workspaceWithSubmodule("parity-foreign");
        const foreign = join(root, "foreign");
        initRepo(foreign);
        rmSync(nested, { recursive: true, force: true });
        cpSync(foreign, nested, { recursive: true });

        // The parity above must not have widened what is deletable: `allowTrackedGitlinks`
        // admits only gitlinks the workspace's own index tracks.
        expect(() => assertRemovableWorkspace(workspacePath, "parity-foreign", src))
            .toThrow("not owned by");
        expect(existsSync(join(nested, "init.txt")), "and nothing is lost").toBe(true);
    });
});

// Driven through `removeWorkspace` rather than through the helper, because a test that calls
// `relayNestedRemovalError` directly passes whatever the removal loop does — reverting the
// loop to the raw relay left it green. The assertion has to come out of the code path the
// operator's command runs.
describe("the error a partial removal actually prints", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-partial-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    it("names the path the operator has, not the quarantine it no longer has", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        for (const name of ["services/api", "services/web"]) {
            const added = spawnSync("git", [
                "-c", "protocol.file.allow=always",
                "submodule", "add", origin, name,
            ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
            expect(added.status, added.stderr).toBe(0);
        }
        spawnSync("git", ["commit", "-am", "add submodules"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "partial").workspacePath;
        // One clean, one dirty: git refuses the dirty one, and it is run against the
        // quarantined copy, so its sentence names a path that is rolled back before the
        // operator reads it.
        const dirty = join(workspacePath, "services", "web");
        writeFileSync(join(dirty, "WIP.txt"), "uncommitted");

        const result = removeWorkspace(src, "partial");

        const said = result.errors.join(" ");
        expect(said, "git's refusal is what we are relaying").toContain("use --force");
        expect(said, "and it must name where the operator's files are").toContain(dirty);
        expect(said, "not a directory that was rolled back before they read the line")
            .not.toContain(".ccc-worktree-quarantine-");
        expect(existsSync(join(dirty, "WIP.txt")), "and the work is still there").toBe(true);
    });
});

// The call site, not something that resembles it.
//
// `assertRemovableWorkspace` being exported made the OPTIONS testable and left
// `handleWorktreeRemove`'s call to it unpinned: reverting src/index.ts to the four-argument
// `assertWorkspaceBranch(wsPath, branch, spawnSync, cwd)` — the exact defect CLI QA found by
// running the real binary — shipped green through a whole suite. That is the fourth time in
// this task a fix was pinned by a test that passed without it.
//
// `handleWorktreeRemove` is not exported, so the only thing that binds it is running the
// entry point. `tsx` runs src/index.ts directly, which avoids asserting against a `dist/`
// that may be stale.
//
// This exercises the real entry point and Git operations against an isolated runtime
// inventory. Real Docker Desktop probes alone took 41 seconds on one host, exceeding
// the test budget before its independent runtime probe even ran. Runtime availability
// must not decide whether this regression actually asserts workspace removal.
describe("the removal preflight, through the CLI entry point", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-cli-preflight-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    it.each([true, false])("removes through the CLI only after a successful runtime inventory (%s)", (inventoryAvailable) => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "cli-loose").workspacePath;
        const nested = join(workspacePath, "services", "api");
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files the operator put here");

        const repoRoot = resolve(__dirname, "..", "..");
        // Intercept only the external runtime transport inside the child. The real
        // CLI, ownership checks, lifecycle lock, and Git removal all execute. Unknown
        // runtime commands fail closed, and no call can reach the developer's daemon.
        const runtimeBin = join(root, "bin");
        const runtimeExecutable = join(runtimeBin, process.platform === "win32" ? "docker.exe" : "docker");
        const runtimeConfig = join(root, "docker-config");
        const runtimeEndpoint = pathToFileURL(join(root, "runtime.sock")).href.replace(/^file:/, "unix:");
        mkdirSync(runtimeBin);
        mkdirSync(runtimeConfig);
        // Real executable discovery must find this private file. The preload intercepts
        // it before OS dispatch; it is deliberately not an executable engine.
        writeFileSync(runtimeExecutable, "private runtime fixture; must be intercepted\n");
        chmodSync(runtimeExecutable, 0o755);
        const captureArgs = ["--config", runtimeConfig, "context", "inspect", "--format", "{{json .}}"];
        const runtimePrefix = ["--config", runtimeConfig, "--host", runtimeEndpoint,
            "--tls=false", "--tlscacert=", "--tlscert=", "--tlskey="];
        const runtimeLog = join(root, "runtime-calls.jsonl");
        const runtimePreload = join(root, "runtime-fixture.cjs");
        writeFileSync(runtimePreload, `
const cp = require("node:child_process");
const fs = require("node:fs");
const original = cp.spawnSync;
const runtimeExecutable = ${JSON.stringify(runtimeExecutable)};
const captureArgs = ${JSON.stringify(captureArgs)};
const runtimePrefix = ${JSON.stringify(runtimePrefix)};
cp.spawnSync = function(command, args, options) {
    if (command !== runtimeExecutable) {
        if (/^(?:docker|podman)(?:\\.(?:com|exe|cmd|bat))?$/i.test(String(command).split(/[\\\\/]/).pop())) {
            throw new Error("Unexpected unpinned runtime: " + command);
        }
        return original.apply(this, arguments);
    }
    if (!Array.isArray(args)) throw new Error("Missing runtime arguments");
    const capture = JSON.stringify(args) === JSON.stringify(captureArgs);
    if (!capture && JSON.stringify(args.slice(0, runtimePrefix.length)) !== JSON.stringify(runtimePrefix)) {
        throw new Error("Unexpected runtime transport: " + JSON.stringify(args));
    }
    fs.appendFileSync(process.env.CCC_FIXTURE_RUNTIME_LOG, JSON.stringify([command, ...args]) + "\\n");
    const key = JSON.stringify(capture ? args : args.slice(runtimePrefix.length));
    let stdout = "";
    let status = 0;
    if (capture) stdout = JSON.stringify({ Name: "default", Endpoints: { docker: { Host: ${JSON.stringify(runtimeEndpoint)} } } });
    else if (key === JSON.stringify(["--version"])) stdout = "Docker version 27.1.1";
    else if (key === JSON.stringify(["info", "--format", "{{.OperatingSystem}}"])) stdout = "Linux";
    else if (key === JSON.stringify(["info", "--format", "{{json .SecurityOptions}}"])) stdout = "[]";
    else if (key === JSON.stringify(["info"])) stdout = "isolated fixture";
    else if (key === JSON.stringify(["ps", "-a", "--format", "{{.Names}}"])) status = process.env.CCC_FIXTURE_INVENTORY === "available" ? 0 : 1;
    else throw new Error("Unexpected runtime command: " + key);
    return { pid: 0, status, signal: null, stdout, stderr: "", output: [null, stdout, ""] };
};
require("node:module").syncBuiltinESMExports();
`);
        const nativeSelectorKeys = new Set(NATIVE_RUNTIME_SELECTOR_KEYS.map(key => key.toUpperCase()));
        const childEnvironment = Object.fromEntries([
            ...Object.entries(process.env).filter(([key]) => {
                const upper = key.toUpperCase();
                return !nativeSelectorKeys.has(upper) && upper !== "NODE_OPTIONS" && upper !== "CCC_RUNTIME"
                    && !upper.startsWith("VITEST") && !upper.startsWith("CCC_FIXTURE_");
            }),
            ["GIT_ALLOW_PROTOCOL", "file"],
            // Keep lifecycle locks and any migration state inside this fixture too.
            ["HOME", root],
            ["USERPROFILE", root],
            ["PATH", [runtimeBin, process.env.PATH ?? ""].join(delimiter)],
            ["DOCKER_CONFIG", runtimeConfig],
            ["CCC_RUNTIME", "docker"],
            ["NODE_OPTIONS", `--require=${JSON.stringify(runtimePreload)}`],
            ["CCC_FIXTURE_RUNTIME_LOG", runtimeLog],
            ["CCC_FIXTURE_INVENTORY", inventoryAvailable ? "available" : "failed"],
        ]) as NodeJS.ProcessEnv;
        // `-f`, not bare `rm`. Same preflight, and it lets this assert the claim the whole fix
        // is about — that the CLI removes what the library removes — instead of stopping at
        // "the preflight did not fire".
        const ran = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), join(repoRoot, "src", "index.ts"), "@cli-loose", "rm", "-f"], {
            cwd: src,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            env: childEnvironment,
            timeout: 120000,
        });
        const output = `${ran.stdout ?? ""}${ran.stderr ?? ""}`;
        expect(ran.error, "the CLI must actually run").toBeUndefined();
        expect(output, `status=${ran.status} signal=${ran.signal}`).not.toBe("");

        // The ownership preflight must not fire. `ccc rm` and `ccc rm -f` both exited 1 with
        // this on a workspace `removeWorkspace()` removes and reports {"errors":[]} for.
        expect(output, "the CLI must not refuse what the library it wraps removes")
            .not.toContain("not owned by");
        const nativeCalls: string[][] = readFileSync(runtimeLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        const captureCall = [runtimeExecutable, ...captureArgs];
        expect(nativeCalls, "real native capture inspects the private executable and config").toContainEqual(captureCall);
        const boundCalls = nativeCalls.filter(call => JSON.stringify(call) !== JSON.stringify(captureCall));
        expect(boundCalls.length, "runtime inventory must use the captured transport").toBeGreaterThan(0);
        for (const call of boundCalls) {
            expect(call.slice(0, runtimePrefix.length + 1), "every bound runtime prefix is pinned")
                .toEqual([runtimeExecutable, ...runtimePrefix]);
        }
        const calls = boundCalls.map(call => ["docker", ...call.slice(runtimePrefix.length + 1)]);
        expect(calls, output).toContainEqual(["docker", "info"]);
        expect(calls, output).toContainEqual(["docker", "ps", "-a", "--format", "{{.Names}}"]);
        expect(output).toContain("Removing workspace");
        if (inventoryAvailable) {
            expect(ran.status, output).toBe(0);
            expect(output).not.toMatch(/error:/i);
            expect(output).toContain("Workspace removed.");
            expect(existsSync(workspacePath), "the CLI removes what the library removes").toBe(false);
        } else {
            expect(ran.status, output).toBe(1);
            expect(output).toContain("Unable to list workspace containers");
            expect(readFileSync(join(nested, "stuff.txt"), "utf8")).toBe("files the operator put here");
            expect(branchExistsInRepo(src, "cli-loose")).toBe("local");
        }
    }, 30000);
});

// "Workspace removed." is not the same as finished. The registration recorded on the other
// side of the container boundary survives the removal still holding the branch, and the next
// `ccc @<branch>` then dies on it with a message whose only noun is a path that does not
// exist here — three commands from ccc's own output, with no remedy named anywhere.
describe("strandedBranchRegistrations", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-stranded-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function sourceWithSubmodule(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, branch).workspacePath;
        return { src, submodule: join(src, "services", "api"), workspacePath };
    }

    it("names the repository still holding the branch after the workspace is gone", () => {
        const { src, submodule, workspacePath } = sourceWithSubmodule("stranded-yes");
        const worktrees = join(src, ".git", "modules", "services", "api", "worktrees");
        writeFileSync(
            join(worktrees, readdirSync(worktrees)[0], "gitdir"),
            "/project/catchy-415bfb4/services/api/.git\n",
        );
        rmSync(workspacePath, { recursive: true, force: true });

        // BOTH: the submodule holds it through the container-side path, and the source root
        // holds it through the workspace path the operator just deleted. An earlier version
        // excluded the workspace path — right for repair, where that registration is the
        // other case, and wrong here, where it is precisely what was left behind.
        expect(strandedBranchRegistrations(src, "stranded-yes").map((e) => e.repository).sort())
            .toEqual([src, submodule].sort());
        // And the remedy it names is the one that works, run rather than read.
        for (const repository of [src, submodule]) {
            expect(spawnSync("git", ["worktree", "prune"], {
                cwd: repository, encoding: "utf-8", stdio: "pipe",
            }).status, repository).toBe(0);
        }
        expect(strandedBranchRegistrations(src, "stranded-yes")).toEqual([]);
        expect(existsSync(createWorkspace(src, "stranded-yes").workspacePath),
            "and the branch is usable again").toBe(true);
    });

    it("says nothing when the removal really did finish", () => {
        const { src } = sourceWithSubmodule("stranded-no");
        expect(removeWorkspace(src, "stranded-no", { force: true }).errors).toEqual([]);

        // A clean removal deregisters as it goes. Advertising a prune here would send the
        // operator to a command with nothing to do, which is its own kind of wrong.
        expect(strandedBranchRegistrations(src, "stranded-no")).toEqual([]);
    });
});

// Two unreachable registrations holding one branch, one of them the destination's own.
// Reachable via `git worktree add --force`, which puts a second worktree on a branch — the
// "at most one holder" premise this task once relied on being false is what makes it
// possible. Review built this after I claimed the state could not be constructed.
//
// What is pinned is the property worth having: repair refuses and puts everything back. Not
// which git error surfaces — measured, that differs with and without the destination
// exclusion, and the excluded path produces the less informative of the two.
describe("two unreachable registrations holding one branch", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-two-holders-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    it("refuses the repair and restores every registration", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "twoh").workspacePath;
        const submodule = join(src, "services", "api");
        const rival = join(root, "other-holder");
        const forced = spawnSync("git", ["worktree", "add", "--force", rival, "twoh"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        });
        expect(forced.status, forced.stderr).toBe(0);

        // Both registered directories gone: both registrations unreachable, and one of them
        // is the destination's own.
        rmSync(rival, { recursive: true, force: true });
        rmSync(join(workspacePath, "services", "api"), { recursive: true, force: true });
        const registry = join(src, ".git", "modules", "services", "api", "worktrees");
        const before = readdirSync(registry).sort();
        expect(before.length, "two holders is the whole point of the fixture").toBe(2);

        const fixed = fixBrokenWorktree(src, workspacePath, "services/api", "twoh", true);

        expect(fixed, "ambiguity is a refusal, not a guess").toBeNull();
        expect(readdirSync(registry).sort(), "and nothing is left displaced").toEqual(before);
        expect(
            readdirSync(registry).some((name) => name.startsWith(".ccc-worktree-quarantine-")),
            "no quarantine survives a refusal",
        ).toBe(false);
    });
});

describe("warnWorktreeRepairFailure's choice of line", () => {
    // Driven through the repair path, not through the helper: the helper was fine, the
    // choice of WHICH line it prints was not. git's "missing but already registered
    // worktree" error is two lines with the path on the first, and taking the last printed
    // the remedy list and dropped the only noun in the message.
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-repair-reason-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    it("prints the line that names a path, not the remedy list under it", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "reason").workspacePath;
        const submodule = join(src, "services", "api");
        const rival = join(root, "other-holder");
        expect(spawnSync("git", ["worktree", "add", "--force", rival, "reason"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        }).status).toBe(0);
        rmSync(rival, { recursive: true, force: true });
        rmSync(join(workspacePath, "services", "api"), { recursive: true, force: true });

        const chunks: string[] = [];
        const original = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        try {
            fixBrokenWorktree(src, workspacePath, "services/api", "reason", true);
        } finally {
            process.stderr.write = original;
        }
        const notice = chunks.join("");

        expect(notice, "the repair failure is reported at all").toContain("git said:");
        expect(notice, "and git's fatal line is what it reports").toContain("fatal:");
        // The remedy list alone names nothing. That is what taking the last line produced.
        expect(notice, "not the bare remedy list under it")
            .not.toMatch(/git said: "use 'add -f' to override/);
    });
});

// Two shapes QA found by running the product, both of which put the operator back where this
// task started: told the thing failed, and told nothing useful about why.
describe("what a failed repair and a finished removal still owe the operator", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-owed-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function workspaceWithSubmodule(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        return {
            src,
            submodule: join(src, "services", "api"),
            workspacePath: createWorkspace(src, branch).workspacePath,
            registry: join(src, ".git", "modules", "services", "api", "worktrees"),
        };
    }

    it("still names a locked registration after the workspace is removed", () => {
        const { src, submodule, workspacePath, registry } = workspaceWithSubmodule("owed-lock");
        writeFileSync(
            join(registry, readdirSync(registry)[0], "gitdir"),
            "/project/catchy-415bfb4/services/api/.git\n",
        );
        writeFileSync(join(registry, readdirSync(registry)[0], "locked"), "portable drive\n");
        rmSync(workspacePath, { recursive: true, force: true });

        const stranded = strandedBranchRegistrations(src, "owed-lock");

        // Skipping locked registrations is right when DISPLACING one — that is git's own
        // protection. Inheriting the skip here made `ccc rm -f` print "Workspace removed."
        // and nothing else, in the one case where `git worktree prune` will not help either.
        expect(stranded.map((entry) => entry.repository)).toContain(submodule);
        // The PATH, not just a flag: `git worktree unlock` takes the worktree path and exits
        // 129 without it, so naming only the repository sent the most-stuck operator to a
        // usage error — the same defect as naming a command that does nothing.
        expect(
            stranded.find((entry) => entry.repository === submodule)?.lockedPaths,
            "and the CLI has to have the path `git worktree unlock` requires",
        ).toEqual(["/project/catchy-415bfb4/services/api"]);
    });
});

describe("gitFailureReason", () => {
    // The three shapes QA measured by running git, verbatim. A NOTE-level test cannot
    // enumerate these — the fixture that would produce the checkout failure aborts at the
    // ownership fence before the NOTE is reached, which is how the first attempt at pinning
    // this ended up asserting nothing at all.
    it("takes the fatal line, not the remedy list under it", () => {
        expect(gitFailureReason(
            "fatal: '/w/src--f' is a missing but already registered worktree;\n"
            + "use 'add -f' to override, or 'prune' or 'remove' to clear\n",
        ), "the path is on the first line, and the semicolon goes with the continuation")
            .toBe("fatal: '/w/src--f' is a missing but already registered worktree");
    });

    it("takes an error line over a success sentence", () => {
        // `git checkout --force` exits 1 like this on a partial checkout. The last line is
        // "Already on '<branch>'" — a success sentence quoted as the reason a repair failed.
        expect(gitFailureReason(
            "error: unable to read sha1 file of a.txt (78981922)\n"
            + "error: invalid object 100644 78981922 for 'a.txt'\n"
            + "Already on 'feature-x'\n",
        )).toBe("error: unable to read sha1 file of a.txt (78981922)");
        expect(gitFailureReason(
            "error: unable to create file sub/b.txt: Permission denied\n"
            + "Already on 'feature-x'\n",
        )).toBe("error: unable to create file sub/b.txt: Permission denied");
    });

    it("takes the last line when git names neither", () => {
        expect(gitFailureReason("something unexpected\nand then this\n")).toBe("and then this");
        expect(gitFailureReason("   \n  \n")).toBeUndefined();
    });
});

// Displacement's rules leaking into the advisory, both of them, one at a time. The locked
// skip was found first and patched with a parameter; the single-holder rule arrived the same
// way, which is what a parameter on a policy question buys you. They are separate functions
// now and this pins the states each rule used to swallow.
describe("what the post-removal advisory reports that displacement refuses", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-advisory-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function sourceWithSubmodule(branch: string) {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        return {
            src,
            submodule: join(src, "services", "api"),
            workspacePath: createWorkspace(src, branch).workspacePath,
        };
    }

    it("names a repository with TWO unreachable holders, where there is more to clean up", () => {
        const { src, submodule, workspacePath } = sourceWithSubmodule("advisory-two");
        // `git worktree add --force` puts a second worktree on the branch. Delete both
        // registered directories and both registrations are unreachable.
        const rival = join(root, "rival");
        expect(spawnSync("git", ["worktree", "add", "--force", rival, "advisory-two"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        }).status).toBe(0);
        rmSync(rival, { recursive: true, force: true });
        rmSync(workspacePath, { recursive: true, force: true });

        const stranded = strandedBranchRegistrations(src, "advisory-two");

        // Under displacement's single-holder rule this was silent — `ccc rm -f` printed
        // "Workspace removed." and nothing else while two registrations held the branch.
        expect(stranded.map((entry) => entry.repository)).toContain(submodule);
    });

    // Pins the ambiguity rule, and the safety property beside it. The outcome is identical
    // either way — null, every registration rolled back — so it is the git error that
    // discriminates, and it needs three unreachable holders before the rule is reached at all.
    it("changes nothing when there are two, and reports a rival", () => {
        const { src, submodule, workspacePath } = sourceWithSubmodule("displace-two");
        // THREE unreachable holders, because the destination's own registration is filtered
        // out BEFORE the count: two rivals leave one candidate and the ambiguity rule never
        // fires. Two earlier versions of this test used two, so the mutation was inert in the
        // fixture and every assertion written against it passed — which is what three
        // assertions surviving one mutation actually meant.
        for (const name of ["rival-a", "rival-b"]) {
            const rival = join(root, name);
            expect(spawnSync("git", ["worktree", "add", "--force", rival, "displace-two"], {
                cwd: submodule, encoding: "utf-8", stdio: "pipe",
            }).status, name).toBe(0);
            rmSync(rival, { recursive: true, force: true });
        }
        // destPath absent too, so it is the third unreachable holder rather than a live one.
        rmSync(join(workspacePath, "services", "api"), { recursive: true, force: true });
        const registry = join(src, ".git", "modules", "services", "api", "worktrees");
        const before = readdirSync(registry).sort();
        expect(before.length, "three holders is what makes the rule reachable").toBe(3);

        const chunks: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        let fixed;
        try {
            fixed = fixBrokenWorktree(src, workspacePath, "services/api", "displace-two", true);
        } finally {
            process.stderr.write = originalWrite;
        }

        // Advising about both and displacing neither are the same decision made twice, in
        // opposite directions. Splitting the function must not have relaxed this one.
        expect(fixed, "ambiguity is still a refusal for the destructive caller").toBeNull();
        expect(readdirSync(registry).sort(), "and nothing was moved aside").toEqual(before);
        // The outcome alone cannot tell the two apart — both return null and both roll back —
        // so the message is what discriminates. WHICH rival git names varies with registry
        // order, so the invariant is the error SHAPE: refusing displaces nothing and git
        // refuses because a rival holds the branch; displacing one anyway quarantines it and
        // git then complains that the destination is registered, which says nothing about the
        // rivals still holding it.
        //
        // Four earlier versions of this assertion passed under the mutation. Three of them
        // because the fixture had two holders and the rule was never reached; the fourth
        // because a `not.toContain` needle of `fatal: ''` — an empty quoted path — is a
        // string git never emits, so it was true no matter what happened. The first defect
        // reported in this task was a vacuous `not.toContain` that let `-f` ship broken
        // through a whole suite, and so was the last one.
        const notice = chunks.join("");
        expect(notice, "git refuses on a rival, not on the destination we did not touch")
            .toContain("already used by worktree at");
        expect(notice, "and not on the destination's own registration, which we left alone")
            .not.toContain("missing but already registered");
    });
});

// The line choice, through ccc's own repair path rather than through a string I transcribed.
//
// `gitFailureReason` is unit-tested against the stderr QA measured, and that proves the
// choice is right for those strings. It does not prove ccc's repair path produces them — if
// git rewords, the unit test keeps passing on the transcription and the NOTE quietly goes
// wrong again. Same gap as a helper test standing in for a call site, which this lineage has
// paid for five times.
//
// Deleting a loose object gives the `error:` / "Already on" shape; corrupting it gives
// `fatal: loose object … is corrupt`. One line apart, both arms from one fixture.
describe("the reason a repair failed, from ccc's own repair path", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-reason-e2e-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function looseObjectOf(repository: string, path: string): string {
        const sha = spawnSync("git", ["rev-parse", `HEAD:${path}`], {
            cwd: repository, encoding: "utf-8", stdio: "pipe",
        }).stdout.trim();
        expect(sha, `${path} must be tracked`).toMatch(/^[0-9a-f]{40}$/);
        const common = spawnSync("git", ["rev-parse", "--git-common-dir"], {
            cwd: repository, encoding: "utf-8", stdio: "pipe",
        }).stdout.trim();
        return join(resolve(repository, common), "objects", sha.slice(0, 2), sha.slice(2));
    }

    function repairAfter(breakObject: (loose: string) => void): string {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        expect(spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" }).status).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "reason-e2e").workspacePath;
        const nested = join(workspacePath, "services", "api");
        // Make repair run: ordinary files where the worktree belongs.
        rmSync(nested, { recursive: true, force: true });
        mkdirSync(nested, { recursive: true });
        writeFileSync(join(nested, "stuff.txt"), "files");

        const loose = looseObjectOf(join(src, "services", "api"), "init.txt");
        chmodSync(loose, 0o644);
        breakObject(loose);

        const chunks: string[] = [];
        const original = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        try {
            fixBrokenWorktree(src, workspacePath, "services/api", "reason-e2e", true);
        } catch {
            // Some breakages abort rather than return null; the NOTE is what is pinned.
        } finally {
            process.stderr.write = original;
        }
        return chunks.join("");
    }

    it("quotes git's error line, not the success sentence git ends on", () => {
        const notice = repairAfter((loose) => rmSync(loose));
        expect(notice, "the repair failure is reported").toContain("git said:");
        expect(notice, "a success sentence is not a reason for a failure")
            .not.toMatch(/git said: "Already on/);
        expect(notice, "and the line it quotes names the cause").toMatch(/git said: "error:/);
    });

    it("prefers git's fatal line when there is one", () => {
        const notice = repairAfter((loose) => writeFileSync(loose, "not an object"));
        expect(notice, "the repair failure is reported").toContain("git said:");
        expect(notice).toMatch(/git said: "fatal:/);
    });
});

// The destination filter, the last untested rule in `registrationToDisplace`. Same fixture
// family as the ambiguity rule one rival fewer, with the assertions swapped — for the same
// structural reason, mirrored:
//
//   three holders  filter leaves two candidates, ambiguity fires, nothing is displaced,
//                  git refuses on a RIVAL
//   two holders    filter leaves one candidate, ccc displaces the rival, git then refuses on
//                  the DESTINATION's own entry
//
// Without the filter the two-holder case has two candidates, ambiguity fires, ccc displaces
// destPath's entry, and git refuses on the rival instead. So the pair of rules is pinned by
// one fixture family and one pair of needles, read in opposite directions.
describe("the destination's own registration is not a rival", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-dest-filter-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    it("so one rival is one candidate, and the rival is what gets displaced", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        const added = spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" });
        expect(added.status, added.stderr).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "dest-filter").workspacePath;
        const submodule = join(src, "services", "api");

        const rival = join(root, "rival");
        expect(spawnSync("git", ["worktree", "add", "--force", rival, "dest-filter"], {
            cwd: submodule, encoding: "utf-8", stdio: "pipe",
        }).status).toBe(0);
        rmSync(rival, { recursive: true, force: true });
        rmSync(join(workspacePath, "services", "api"), { recursive: true, force: true });
        const registry = join(src, ".git", "modules", "services", "api", "worktrees");
        expect(readdirSync(registry).length, "two holders, one of them the destination").toBe(2);

        const chunks: string[] = [];
        const originalWrite = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        try {
            fixBrokenWorktree(src, workspacePath, "services/api", "dest-filter", true);
        } finally {
            process.stderr.write = originalWrite;
        }
        const notice = chunks.join("");

        // Both needles are real in the variant that should show them, which is what the guide
        // now demands of a `not.toContain`: with the filter git names the destination, and
        // without it git names the rival.
        expect(notice, "the rival was displaced, so git refuses on the destination's own entry")
            .toContain("missing but already registered");
        expect(notice, "and not on the rival, which is no longer registered")
            .not.toContain("already used by worktree at");
    });
});

// The skip NOTE claims two things about what the operator can do next, and both are true
// only in the unified layout. In multi-repo `ccc @<branch>` dies with a raw
// `Workspace repository '<name>' is not owned by its source repository` and `ccc rm -f`
// refuses with the same, so an unconditional NOTE promised a repair that crashes and a
// deletion that does not happen. Fourth time in this task a claim was measured in one layout
// and shipped for both, and the third of those is what put "run it in both layouts before it
// ships" in the guide — so both layouts are asserted here.
describe("the skip NOTE, in both layouts", () => {
    let root: string;
    let previousProtocol: string | undefined;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-note-layout-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
        previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
        process.env.GIT_ALLOW_PROTOCOL = "file";
    });

    afterEach(() => {
        if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
        else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
        rmSync(root, { recursive: true, force: true });
    });

    function noticeFor(workspacePath: string, source: string): string {
        const chunks: string[] = [];
        const original = process.stderr.write;
        process.stderr.write = ((chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        try {
            getWorktreeGitMounts(workspacePath, true, source);
        } catch {
            // The NOTE is what is pinned; whether the mounts resolve is other tests' business.
        } finally {
            process.stderr.write = original;
        }
        return chunks.join("");
    }

    it("offers the repair in the unified layout, where it works", () => {
        const origin = join(root, "origin");
        const src = join(root, "src");
        initRepo(origin);
        initRepo(src);
        expect(spawnSync("git", [
            "-c", "protocol.file.allow=always",
            "submodule", "add", origin, "services/api",
        ], { cwd: src, encoding: "utf-8", stdio: "pipe" }).status).toBe(0);
        spawnSync("git", ["commit", "-am", "add submodule"], { cwd: src, stdio: "pipe" });
        const workspacePath = createWorkspace(src, "note-unified").workspacePath;
        const registry = join(src, ".git", "modules", "services", "api", "worktrees");
        writeFileSync(
            join(registry, readdirSync(registry)[0], "gitdir"),
            "/project/catchy-415bfb4/services/api/.git\n",
        );

        const notice = noticeFor(workspacePath, src);

        expect(notice, "here `ccc @<branch>` does repair it").toContain("`ccc @<branch>`");
        expect(notice, "and -f does delete it").toContain("`ccc rm -f` deletes");
    });

    it("does not offer it in the multi-repo layout, where it crashes", () => {
        const src = join(root, "proj");
        mkdirSync(src, { recursive: true });
        initRepo(join(src, "api"));
        expect(existsSync(join(src, ".git")), "multi-repo means no git at the root").toBe(false);
        const workspacePath = createWorkspace(src, "note-multi").workspacePath;
        const registry = join(src, "api", ".git", "worktrees");
        writeFileSync(
            join(registry, readdirSync(registry)[0], "gitdir"),
            "/project/proj-abc/api/.git\n",
        );

        const notice = noticeFor(workspacePath, src);

        expect(notice, "the NOTE still fires").toContain("does not exist here");
        expect(notice, "but it must not send them to a command that raises")
            .not.toContain("`ccc @<branch>`");
        expect(notice, "nor promise a deletion that is refused")
            .not.toContain("`ccc rm -f` deletes");
        // What it gives instead is the ownership refusal's remedy, which was run end to end
        // in this layout and terminates.
        expect(notice, "and it gives the one that works").toContain("git worktree prune");
        // The arm is chosen by the WORKSPACE's layout while the claims it makes are decided by
        // the SOURCE's, and the two come apart — a workspace whose root `.git` is gone reaches
        // this arm from a unified source that still holds the branch at its root. Pruning only
        // the nested repositories there leaves that registration and the next `ccc @<branch>`
        // dies on it, so the source has to be named. It is the sentence ccc already ships in
        // the ownership refusal.
        expect(notice, "including the registration a nested-only prune leaves behind")
            .toContain("the source repository if it is one");
    });
});

// Every defect this notice has had was a defect in its TEXT, and the text was the one thing
// no test read: `git worktree prune`, which does nothing to a locked registration;
// `git worktree unlock` with no argument, which exits 129; and unlock of the FIRST locked
// path plus "prune there", which clears one of the listed repositories and leaves the operator
// refused by the next `ccc @<branch>` on the second. The only assertion that would have caught
// the third is the one that runs what was printed and then asks whether anything still holds
// the branch — so that is what this does.
describe("the stranded-branch notice, run as printed", () => {
    let root: string;

    beforeEach(() => {
        root = join(tmpdir(), `ccc-stranded-notice-${randomUUID()}`);
        mkdirSync(root, { recursive: true });
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function runPrintedCommands(commands: string[]): void {
        for (const command of commands) {
            // Let the host shell parse the printed quotes; splitting on spaces passes them
            // literally to Git and breaks native Windows paths as well as paths with spaces.
            const result = spawnSync(command, {
                shell: true, cwd: tmpdir(), encoding: "utf-8", stdio: "pipe",
            });
            expect(result.error).toBeUndefined();
            expect(result.status, `${command}\n${result.stderr}`).toBe(0);
        }
    }

    function strandedRepository(name: string, lock: boolean): string {
        const repository = join(root, "src", name);
        initRepo(repository);
        expect(spawnSync("git", ["branch", "feat"], { cwd: repository, stdio: "pipe" }).status)
            .toBe(0);
        const checkout = join(root, `wt-${name}`);
        expect(spawnSync("git", ["worktree", "add", "--force", checkout, "feat"], {
            cwd: repository,
            stdio: "pipe",
        }).status).toBe(0);
        // The container boundary, written down: the registration survives, recording a path
        // that does not resolve on this side.
        const registry = join(repository, ".git", "worktrees");
        const recorded = `/project/catchy-415bfb4/${name}`;
        writeFileSync(join(registry, readdirSync(registry)[0], "gitdir"), `${recorded}/.git\n`);
        rmSync(checkout, { recursive: true, force: true });
        if (lock) {
            // By the recorded path, which is what git takes and what ccc reports.
            expect(spawnSync("git", ["worktree", "lock", recorded], {
                cwd: repository,
                stdio: "pipe",
            }).status, "the fixture's whole point is a lock prune will not clear").toBe(0);
        }
        return repository;
    }

    it("clears every listed repository, not just the first locked one", () => {
        const api = strandedRepository("api", true);
        const web = strandedRepository("web", false);
        const source = join(root, "src");

        const stranded = strandedBranchRegistrations(source, "feat");
        expect(stranded.map((entry) => entry.repository).sort(), "both are stranded")
            .toEqual([api, web].sort());

        const notice = strandedBranchNotice("feat", stranded);
        // The two sentences nothing read until a mutation deleted each of them and the whole
        // suite stayed green: the one naming the branch that is still held, and the one saying
        // the lines below are commands to run. Without them this is a bare list of paths and
        // git invocations with no statement of what happened or what to do. Anchored by
        // POSITION — everything before the first command — rather than by exact wording, so it
        // pins the two claims without freezing the prose around them.
        const preamble = notice.split("\n")
            .slice(0, notice.split("\n").findIndex((line) => line.trim().startsWith("git -C")))
            .join("\n");
        expect(preamble, "it says which branch is held, and that these are to be run")
            .toMatch(/Branch 'feat'[\s\S]*Run/);
        const commands = notice
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("git -C"));
        // Both repositories get an instruction. The version this replaced printed one command
        // naming one path, and a repository stranded without a lock got no command at all.
        expect(commands.some((line) => line.includes(api)), "api is named").toBe(true);
        expect(commands.some((line) => line.includes(web)), "and so is web").toBe(true);
        // Order inside a repository is load-bearing: prune first does nothing to the locked
        // registration, and unlocking afterwards leaves it registered.
        expect(
            commands.findIndex((line) => line.includes("unlock")),
            "unlock comes before the prune it enables",
        ).toBeLessThan(commands.findIndex((line) => line.includes(`${pasteableArgument(api)} worktree prune`)));

        runPrintedCommands(commands);

        expect(
            strandedBranchRegistrations(source, "feat"),
            "and after them nothing holds the branch — the next `ccc @feat` will not refuse",
        ).toEqual([]);
    });

    // A recorded path that begins with a dash. Where it comes from: a gitdir file decides where
    // the path starts; Git reports a literal or management-relative resolved spelling,
    // depending on its version, and the value
    // crosses the container boundary. Without the `--` separator git parses it as options and
    // answers `error: unknown switch 'f'` with a usage line, exit 129 — the exact failure this
    // notice was rewritten to stop producing, reintroduced by the notice itself.
    it("survives a recorded path that begins with a dash", () => {
        const source = join(root, "src");
        initRepo(source);
        expect(spawnSync("git", ["branch", "feat"], { cwd: source, stdio: "pipe" }).status)
            .toBe(0);
        const checkout = join(root, "wt");
        expect(spawnSync("git", ["worktree", "add", "--force", checkout, "feat"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);
        const registry = join(source, ".git", "worktrees");
        writeFileSync(join(registry, readdirSync(registry)[0], "gitdir"), "-foo/.git\n");
        rmSync(checkout, { recursive: true, force: true });
        // Newer Git resolves relative backpointers from the management entry;
        // older Git reports them literally. Use Git's actual recorded spelling.
        const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
            cwd: source, encoding: "utf-8", stdio: "pipe",
        });
        expect(listed.status, listed.stderr).toBe(0);
        const recordedPath = listed.stdout.split("\n\n")
            .find((record) => record.includes("branch refs/heads/feat"))!
            .split("\n").find((line) => line.startsWith("worktree "))!.slice(9);
        expect(spawnSync("git", ["worktree", "lock", "--", recordedPath], {
            cwd: source,
            stdio: "pipe",
        }).status, "the fixture itself proves git needs the separator").toBe(0);

        const stranded = strandedBranchRegistrations(source, "feat");
        expect(stranded[0]?.lockedPaths).toEqual([recordedPath]);

        const commands = strandedBranchNotice("feat", stranded)
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("git -C"));
        runPrintedCommands(commands);
        expect(strandedBranchRegistrations(source, "feat")).toEqual([]);
    });
    it("keeps a literal dash path behind the cleanup argument separator", () => {
        const notice = strandedBranchNotice("feat", [{
            repository: "/source", lockedPaths: ["-foo"],
        }]);
        expect(notice).toContain("worktree unlock -- -foo");
    });
    // A worktree of the source that lives INSIDE the source. The scan runs with
    // allowRegisteredWorktrees, so it is found as its own repository — but it shares the
    // source's registry, so the one stranded registration was reported twice and the block
    // told the operator to unlock it twice. The second command then fails with `is not a
    // working tree`, and under `sh -e` — which is how a pasted block behaves — that aborts
    // everything after it. The remedy stopped halfway.
    it("reports one registration once, however many worktrees share its registry", () => {
        const source = join(root, "src");
        initRepo(source);
        expect(spawnSync("git", ["branch", "feat"], { cwd: source, stdio: "pipe" }).status)
            .toBe(0);
        expect(spawnSync("git", ["branch", "sibling"], { cwd: source, stdio: "pipe" }).status)
            .toBe(0);
        // The second worktree, inside the source tree itself.
        expect(spawnSync("git", ["worktree", "add", "--force", join(source, "inside"), "sibling"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);
        // And the stranded holder of the branch being removed.
        const checkout = join(root, "wt");
        expect(spawnSync("git", ["worktree", "add", "--force", checkout, "feat"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);
        const registry = join(source, ".git", "worktrees");
        const entry = readdirSync(registry).find((name) => name.endsWith("wt"))!;
        writeFileSync(join(registry, entry, "gitdir"), "/project/catchy-415bfb4/wt/.git\n");
        rmSync(checkout, { recursive: true, force: true });
        expect(spawnSync("git", ["worktree", "lock", "/project/catchy-415bfb4/wt"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);

        const stranded = strandedBranchRegistrations(source, "feat");

        expect(stranded, "one registry, one entry — not one per worktree of it").toHaveLength(1);
        // And the block it produces runs to the end, which is the consequence that matters.
        const commands = strandedBranchNotice("feat", stranded)
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("git -C"));
        runPrintedCommands(commands);
        expect(strandedBranchRegistrations(source, "feat")).toEqual([]);
    });

    // The other shape, and the one the test above cannot see: N locked holders in ONE
    // repository. `git worktree add --force` really does register a second holder of one
    // branch — measured, git 2.43.0 — so "the locked path" was never a single thing, and a
    // notice that emitted lockedPaths[0] per repository would still leave the second holder
    // behind. Here the repository is also the source root, which is the shape the operator
    // hits when the source itself is the checkout ccc worked from.
    it("unlocks every holder in a repository, not just its first", () => {
        const source = join(root, "src");
        initRepo(source);
        expect(spawnSync("git", ["branch", "feat"], { cwd: source, stdio: "pipe" }).status)
            .toBe(0);
        for (const name of ["wt1", "wt2"]) {
            const checkout = join(root, name);
            expect(spawnSync("git", ["worktree", "add", "--force", checkout, "feat"], {
                cwd: source,
                stdio: "pipe",
            }).status).toBe(0);
            const registry = join(source, ".git", "worktrees");
            const entry = readdirSync(registry).find((candidate) => candidate.endsWith(name))!;
            const recorded = `/project/catchy-415bfb4/${name}`;
            writeFileSync(join(registry, entry, "gitdir"), `${recorded}/.git\n`);
            rmSync(checkout, { recursive: true, force: true });
            expect(spawnSync("git", ["worktree", "lock", recorded], {
                cwd: source,
                stdio: "pipe",
            }).status).toBe(0);
        }

        const stranded = strandedBranchRegistrations(source, "feat");
        expect(stranded, "one repository, two locked holders").toEqual([
            {
                repository: source,
                lockedPaths: ["/project/catchy-415bfb4/wt1", "/project/catchy-415bfb4/wt2"],
            },
        ]);

        runPrintedCommands(strandedBranchNotice("feat", stranded)
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("git -C")));

        expect(strandedBranchRegistrations(source, "feat"), "both holders gone").toEqual([]);
    });

    // The repository path is the operator's, not ccc's, and on the host this task was reported
    // from it looks like `C:\Users\Kyeong Jae\...`. Printed bare, the command stops at the
    // space: `fatal: cannot change to '...\Kyeong': No such file or directory`, measured. A
    // remedy that cannot be pasted is the same defect as a remedy that does nothing, which is
    // what this notice has now been fixed for three times.
    it("quotes a path with a space so the command still runs", () => {
        const source = join(root, "Kyeong Jae", "src");
        mkdirSync(dirname(source), { recursive: true });
        initRepo(source);
        expect(spawnSync("git", ["branch", "feat"], { cwd: source, stdio: "pipe" }).status)
            .toBe(0);
        const checkout = join(root, "wt");
        expect(spawnSync("git", ["worktree", "add", "--force", checkout, "feat"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);
        const registry = join(source, ".git", "worktrees");
        writeFileSync(
            join(registry, readdirSync(registry)[0], "gitdir"),
            "/project/catchy 415bfb4/wt/.git\n",
        );
        rmSync(checkout, { recursive: true, force: true });
        // Locked, and the RECORDED path carries the space too — not just the repository. The
        // notice quotes both through the same helper, and a mutation that dropped the quoting
        // from the recorded path alone went uncaught while the fixture's recorded path was a
        // plain one: the control-character property was pinned, the shell-quoting property was
        // not.
        expect(spawnSync("git", ["worktree", "lock", "/project/catchy 415bfb4/wt"], {
            cwd: source,
            stdio: "pipe",
        }).status).toBe(0);

        const stranded = strandedBranchRegistrations(source, "feat");
        const commands = strandedBranchNotice("feat", stranded)
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("git -C"));

        expect(commands[0], "double quotes: the one form bash, cmd and PowerShell agree on")
            .toContain(`"${source}"`);
        // Execute the printed quotes through the host shell, stopping on the first failure.
        runPrintedCommands(commands);
        expect(strandedBranchRegistrations(source, "feat")).toEqual([]);
    });
});

// The recorded path is read verbatim out of a registry `gitdir` file — from the other side of
// the container boundary, which is the whole subject of this task — and then printed into a
// block headed "Run these". So what a shell does with it is the question, and "it is escaped"
// was the wrong answer: the escaped form was `JSON.stringify`, which is double quotes, and
// `$( )` substitutes inside those. Portable quoting contracts are paired with actual
// POSIX parsing wherever a POSIX shell is available.
describe("pasteableArgument", () => {
    const cases = [
        ["an ordinary path", "/src/api", "/src/api"],
        ["a path with a space", "/home/kj/My Projects/src", '"/home/kj/My Projects/src"'],
        ["a Windows path with a space", "C:\\Users\\Kyeong Jae\\catchy", '"C:\\Users\\Kyeong Jae\\catchy"'],
        ["a path that would substitute", "/project/$(id)/api", "'/project/$(id)/api'"],
        ["a path with a backtick", "/project/`id`/api", "'/project/`id`/api'"],
        ["a path with shell separators", "/project/x;id;#/api", '"/project/x;id;#/api"'],
        ["a path with a quote", "/project/it's/api", '"/project/it\'s/api"'],
        ["a path with a double quote", '/project/say"hi"/api', '\'/project/say"hi"/api\''],
        ["a Windows path ending in a separator", "C:\\Users\\Kyeong Jae\\", "'C:\\Users\\Kyeong Jae\\'"],
        ["a Windows path without a space", "C:\\dev\\proj", '"C:\\dev\\proj"'],
        ["a UNC path", "\\\\server\\share\\repo", "'\\\\server\\share\\repo'"],
        ["a path with a quote and an expander", "/project/it's$HOME/api", "'/project/it'\\''s$HOME/api'"],
        ["a path with a cmd variable", "/project/%USERPROFILE%/api", "/project/%USERPROFILE%/api"],
    ] as const;

    // These quoting contracts run on every host, including hosts without a POSIX shell.
    it.each(cases)("quotes %s without changing its text", (_label, value, expected) => {
        expect(pasteableArgument(value)).toBe(expected);
    });

    it("hands every quoted argument to an available POSIX shell unchanged", (context) => {
        const candidates = process.platform === "win32"
            ? [
                { command: "sh.exe", args: ["-s"] },
                { command: "wsl.exe", args: ["--exec", "/bin/sh", "-s"] },
                { command: "bash.exe", args: ["-s"] },
            ]
            : [
                { command: "sh", args: ["-s"] },
                { command: "bash", args: ["-s"] },
            ];
        const attempts: string[] = [];
        const shell = candidates.find(candidate => {
            const probe = spawnSync(candidate.command, candidate.args, {
                input: "printf '%s' ccc-posix-shell\n", encoding: "utf-8", stdio: "pipe",
            });
            attempts.push(`${candidate.command} ${candidate.args.join(" ")}: ${probe.error?.message ?? `exit ${probe.status}: ${probe.stderr}`}`);
            return !probe.error && probe.status === 0 && probe.stdout === "ccc-posix-shell";
        });
        if (!shell) {
            context.skip(`POSIX stdin execution requires sh, bash, or WSL; portable quoting contracts run separately. ${attempts.join("; ")}`);
            return;
        }
        // Scripts travel through stdin: Windows launchers can reparse a quoted -c argument.
        // One shell parses every case, with NUL framing preserving each result exactly.
        const script = ["set -e", ...cases.map(([, value]) => `printf '%s\\0' ${pasteableArgument(value)}`)].join("\n") + "\n";
        const invocation = `${shell.command} ${shell.args.join(" ")}`;
        const ran = spawnSync(shell.command, shell.args, {
            input: script, encoding: "utf-8", stdio: "pipe",
        });
        expect(ran.error, invocation).toBeUndefined();
        expect(ran.status, `${invocation}\n${ran.stderr}`).toBe(0);
        const observed = ran.stdout.split("\0");
        expect(observed.pop(), `${invocation}: final NUL delimiter`).toBe("");
        expect(observed, invocation).toHaveLength(cases.length);
        for (const [index, [label, value]] of cases.entries()) {
            expect(observed[index], `${invocation}: ${label}`).toBe(value);
        }
    });

    it("does not put an expanding value inside double quotes", () => {
        expect(pasteableArgument("/project/$(id)/api")).toBe("'/project/$(id)/api'");
    });
});

// Running ccc from a repository that is itself nested puts the workspace inside the outer
// repository, because ccc places a workspace beside its source. The consequences show up much
// later and somewhere else -- untracked content in the outer repository, and checkouts that
// its nested-repository scan has to attribute to someone else -- so it is said at the moment
// it happens rather than discovered afterwards.
describe("workspace created inside another repository", () => {
    let tmpDir: string;
    let warnings: string[];
    let writeSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
        warnings = [];
        writeSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
            warnings.push(String(chunk));
            return true;
        });
    });

    afterEach(() => {
        writeSpy.mockRestore();
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("says so, naming the workspace and the repository that will contain it", () => {
        const outer = join(tmpDir, "outer");
        const inner = join(outer, "inner");
        mkdirSync(inner, { recursive: true });
        initRepo(outer);
        initRepo(inner);

        createWorkspace(inner, "nested-branch");

        const note = warnings.join("");
        expect(note).toContain("Creating this workspace inside another Git repository");
        expect(note).toContain(JSON.stringify(join(outer, `inner${WORKTREE_SEPARATOR}nested-branch`)));
        expect(note).toContain(JSON.stringify(outer));
    });

    it("stays quiet when the workspace lands outside every repository", () => {
        const source = join(tmpDir, "source");
        mkdirSync(source, { recursive: true });
        initRepo(source);

        createWorkspace(source, "plain-branch");

        expect(warnings.join("")).not.toContain("inside another Git repository");
    });

    it("finds the nearest enclosing working tree, and none above the root", () => {
        const outer = join(tmpDir, "outer");
        const inner = join(outer, "inner");
        const deep = join(inner, "a", "b");
        mkdirSync(deep, { recursive: true });
        initRepo(outer);
        initRepo(inner);

        expect(enclosingGitWorkingTree(deep)).toBe(inner);
        expect(enclosingGitWorkingTree(outer)).toBe(outer);
        expect(enclosingGitWorkingTree(tmpDir)).toBeNull();
    });
});

// The scan and the removal refusal describe the same directory, and they disagreed: the scan
// said "a linked worktree whose registration no longer points back to it -- your files are
// untouched", and the refusal two lines later called it "a nested Git repository ccc does not
// manage", whose only stated way out was -f. Deleting is exactly what must not follow from a
// broken link.
describe("unmanagedPathRefusal classification", () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = join(tmpdir(), `ccc-test-${randomUUID()}`);
        mkdirSync(tmpDir, { recursive: true });
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    function refusalFor(path: string): string {
        return unmanagedPathRefusal(path, pathContent(path));
    }

    it("tells a broken worktree link apart from a repository of its own", () => {
        const worktreeCheckout = join(tmpDir, "checkout");
        mkdirSync(worktreeCheckout, { recursive: true });
        writeFileSync(
            join(worktreeCheckout, ".git"),
            `gitdir: ${join(tmpDir, "source", ".git", "worktrees", "checkout")}\n`,
        );

        const refusal = refusalFor(worktreeCheckout);
        expect(refusal).toContain("linked Git worktree whose registration is broken");
        expect(refusal).toContain("only the link is broken");
        expect(refusal).not.toContain("does not manage");
        // Still the way through, because a workspace removal takes what is inside it.
        expect(refusal).toContain("re-run with -f");
    });

    // A repository that genuinely is not ccc's keeps the old refusal. Softening that would be
    // the opposite mistake: offering to relink something with no link to repair.
    it("still refuses a repository of its own as unmanaged", () => {
        const ownRepository = join(tmpDir, "standalone");
        mkdirSync(join(ownRepository, ".git"), { recursive: true });

        const refusal = refusalFor(ownRepository);
        expect(refusal).toContain("does not manage");
        expect(refusal).not.toContain("registration is broken");
    });

    // The recorded target is deliberately absent above and here: a checkout whose
    // administrative directory is gone is still a linked worktree, and that is precisely the
    // case where calling it a repository of its own misleads.
    it("does not mistake an ordinary gitlink file for a worktree link", () => {
        const submodule = join(tmpDir, "submodule");
        mkdirSync(submodule, { recursive: true });
        writeFileSync(join(submodule, ".git"), `gitdir: ${join(tmpDir, "parent", ".git", "modules", "submodule")}\n`);

        expect(refusalFor(submodule)).toContain("does not manage");
    });
});
