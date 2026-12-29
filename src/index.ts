#!/usr/bin/env node

import "@ccc/device-lab/program-search.js";
import { typedPlace } from "./real-path.js";
import { earlierLogins, returnEarlierLogin } from "./credentials/adapters/earlier-login.js";
import { isAgentAction } from "./agent/domain/actions.js";
import { checkForgettable, forgetProfile, remembersProfile } from "./account/adapters/forget.js";
import { isNamedTool, namedProfile } from "./credentials/domain/session-account.js";
import { spawnSync } from "child_process";
import { linkedCodexPorts, preparedContainerPorts } from "./environment/composition/prepared-container.js";
import { linkedCodexVariable, preparedContainerVariable } from "./environment/domain/environment.js";
import { createContainerExec } from "./container/application/container-exec.js";
import { createMiseConfigSetup } from "./tooling/application/mise-config.js";
import { assertProjectFolder, createNativeContainerExecPorts } from "./container/composition/container-exec.js";
import { MANAGED_CONTAINER_NAME_PATTERN } from "./container/domain/managed-names.js";
import { ensureDirs } from "./container/composition/host-directories.js";
import type { ContainerExecOptions } from "./container/ports/container-exec.js";
import { createWorkspaceOpen } from "./workspace/application/open.js";
import { createWorkspaceOpenPresentation } from "./workspace/presentation/open-presentation.js";
import { runWorktreeLifecycleOperation } from "./workspace/composition/worktree-lifecycle.js";
import * as workspaceCliRemoval from "./workspace/application/cli-removal.js";
import * as workspaceRemovalPresentation from "./workspace/presentation/workspace-removal-presentation.js";
import type { WorkspaceCliContainerRuntime } from "./workspace/ports/cli-removal.js";
import { createNativeWorkspaceCliContainerRuntime } from "./workspace/adapters/workspace-cli-container-runtime.js";
import { workspaceMark } from "./workspace/adapters/workspace-command.js";
import { createWorkspaceContentRepairAdmission } from "./workspace/application/content-repair-admission.js";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "fs";
import { dirname, join, relative, resolve } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import {
    scanVersionFiles,
    detectMiseTools,
    formatMiseConfig,
} from "./scanner.js";
import { isThere, writeMiseConfig } from "./tooling/adapters/mise-config.js";
import { miseFile } from "./environment/adapters/mise.js";
import { getProjectId, CONTAINER_ENV_KEY, CONTAINER_ENV_VALUE, prompt, DATA_DIR, CLI_VERSION, LAB_RUNNER_PROFILE_NAME } from "./utils.js";

import { hasAnyActiveSessionsExcept, retireClipboardServerFromPortFile } from "./clipboard-server.js";
import { keepFailure } from "./failure/adapters/plain-failure.js";
import { DEFAULT_PROFILE_NAME, failureLog, migrateHomeLayout, normalizeProfile } from "./home-layout.js";
import { hasLegacyHomeLayoutContainerMounts } from "./home-layout-container-guard.js";
import { prepareRuntimeBindHome, withRuntimeBindGuard } from "./runtime/adapters/runtime-bind-authority.js";
import type { RuntimeBindHomePreparation } from "./runtime/ports/runtime-bind-authority.js";
import { formatContainerStartupError } from "./container-restart-guidance.js";
import { allowHostSocket, hostSocketAllowed, hostSocketAlways } from "./docker-access.js";
import { isMissingOrEmpty } from "./workspace/adapters/files.js";
import { clearEmptiedWorkspace } from "./workspace/composition/creation.js";
import { concerns, interrupted } from "./workspace/adapters/moves.js";
import { requireGit } from "./git/adapters/host-git.js";
import { parseWorktreeArg, validateBranchName, listWorkspaces, workspaceCurrentBranch, createWorkspace, removeWorkspace, repairWorkspace, detectBrokenWorktrees, fixBrokenWorktree, getWorkspacePath, assertWorkspaceBranch, assertWorkspaceRootOwnership, strandedBranchRegistrations, terminalSafeLiteral, pasteableArgument, type StrandedBranchRegistration, repairWorkspaceRootOwnership, hasGitMetadata, isWorktreeWorkspace, assertWorkspaceReady, workspaceExists, needsSubmoduleSetup, initWithSubmodules, DamagedWorkspaceMetadataError, MissingWorkspaceRootRegistrationError, canRecreateMissingWorkspaceRootRegistration, WorktreeContentConflictError, setAsideConflictingContent, repairWorkspaceWorktree } from "./worktree.js";
import { getContainerName, ensureDockerRunning, isDockerRunning, isContainerRunning, isContainerExists, getContainerIdentity, getManagedProjectContainerIdentity, type ContainerIdentity, isImageExists, getImageLabel, stopProjectContainer, removeProjectContainer } from "./docker.js";
import { getActiveSessionsForProjectFamily, withProjectFamilyLifecycleLock, withProjectFamilyLifecycleLockAsync, cleanupSession } from "./session.js";
import {
    validateProfileName,
    listProfiles,
    profileExists,
    createProfile,
    removeProfile,
    BUILTIN_PROFILES,
    isBuiltinProfile,
    ensureProfile,
} from "./profile.js";
import { liveSessionsOfProfile } from "./profile-sessions.js";
import { getToolByName, getAllTools, type ToolDefinition } from "./tool-registry.js";
import { endWhenAsked } from "./terminal/adapters/asked.js";
import { keepEndWord } from "./terminal/adapters/program-end.js";
import { heldVariable, staysOpen } from "./terminal/domain/held.js";
import { resolveTool, getDefaultToolPreference, setDefaultToolPreference } from "./tool-detect.js";
import { formatRuntimeSummary, runtimeSpawnSync, getRuntimeInvocation, lacksContainerRuntime, runWithNativeRuntimeInvocation, setRuntimeOverride } from "./container-runtime.js";
import { parseRuntimeOverride } from "./runtime/domain/container-runtime.js";
import { devicesCliAsync } from "./device-lab-admin.js";
import { labsCli } from "./lab-runner-admin.js";
import { CccError } from "./failure/domain/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);


// === Helpers ===
const DEFAULT_MISE_CONFIG_CONTENT = `[tools]
# No tools detected - add your tools here
# node = "24"
`;

// Write mise.toml from the versions the project files name. Their text never leaves this process.
function runProjectToolDetection(miseConfigPath: string, scannedFiles: Map<string, string>): undefined {
    const detected = detectMiseTools(scannedFiles);
    const { tools, assumed } = detected;
    console.error(`Found ${scannedFiles.size} version file(s), ${tools.size} tool(s).`);
    if (tools.size > 0) writeMiseConfig(miseConfigPath, formatMiseConfig(detected));
    if (assumed.size > 0) {
        console.error(`No version found for ${[...assumed].join(", ")}. mise.toml has a common one; change it there if it does not fit: `
            + [...assumed].map(tool => `${tool} ${tools.get(tool)}`).join(", "));
    }
    return undefined;
}

/**
 * Build the in-container command line for a tool. defaultFlags are placed:
 *   - AFTER the subcommand when args[0] is a known subcommand that accepts them
 *   - dropped entirely when args[0] is a known subcommand that rejects them
 *   - dropped as well when the caller names an option that takes their place
 *   - BEFORE all args otherwise (default-chat mode or unrecognized leading arg)
 *
 * Per-subcommand placement is required for tools whose top-level flags are
 * actually defined on each subcommand (e.g. codex's
 * --dangerously-bypass-approvals-and-sandbox). Placing them before the
 * subcommand silently neutralizes them on the subcommand path.
 */
export function buildToolInvocation(tool: ToolDefinition, args: string[]): string[] {
    const first = args[0], end = args.indexOf("--");
    const isChosen = (end < 0 ? args : args.slice(0, end)).some(arg => tool.defaultFlagsYieldTo?.some(name => arg === name || arg.startsWith(name + "=")));
    const defaultFlags = isChosen ? [] : tool.defaultFlags;
    if (first && tool.subcommands?.includes(first)) {
        const rest = args.slice(1);
        const accepts = tool.subcommandsAcceptingDefaultFlags?.includes(first) ?? false;
        if (accepts) {
            return [tool.binary, first, ...defaultFlags, ...rest];
        }
        return [tool.binary, first, ...rest];
    }
    return [tool.binary, ...defaultFlags, ...args];
}

const miseConfigSetup = createMiseConfigSetup({
    configPath: projectPath => join(projectPath, "mise.toml"),
    // A link counts too, wherever it leads.
    hasConfig: projectPath => miseFile(projectPath) !== undefined || isThere(join(projectPath, ".mise.toml")),
    canAsk: () => Boolean(process.stdin.isTTY),
    skipMarkerPath: projectPath => join(DATA_DIR, "mise-prompt-skipped", getProjectId(projectPath)),
    exists: isThere,
    scanVersionFiles,
    chooseCreation: async () => {
        const answer = await prompt(
            "Create mise.toml? (auto-detect tools) [Y/n]: ",
            true,
        );
        // The end of the input is no answer.
        if (answer === "" || answer === "y" || answer === "yes") return "create";
        return answer === "n" || answer === "no" ? "remember-skip" : "skip-once";
    },
    runToolDetection: (_projectPath, configPath, files) => runProjectToolDetection(configPath, files),
    writeDefaultConfig: path => writeMiseConfig(path, DEFAULT_MISE_CONFIG_CONTENT),
    rememberSkip: path => {
        mkdirSync(dirname(path), {recursive: true});
        writeFileSync(path, "");
        return undefined;
    },
    // The output of the command that follows stays clean.
    report: event => {
        switch (event.kind) {
            case "missing-config":
                console.error(`\nNo mise.toml found in project.`);
                break;
            case "scanning":
                console.error("Scanning project files...");
                break;
            case "created":
                console.error(`Created: ${event.path}`);
                break;
            case "skipping":
                console.error("Skipping mise.toml creation.");
                break;
            case "remembered":
                console.error(`Remembered for this project. To ask again, delete: ${event.path}`);
                break;
            case "preference-save-failed":
                console.warn("Could not save mise prompt preference; you may be asked again next time.");
                break;
        }
        return undefined;
    },
});

// Check if mise.toml exists and offer to create if not
export async function ensureMiseConfig(projectPath: string): Promise<void> {
    return miseConfigSetup.ensure(projectPath);
}

const containerExecPorts = createNativeContainerExecPorts({
    ensureDirectories: ensureDirs,
    ensureProjectTools: ensureMiseConfig,
    assetDirectory: __dirname,
    trustedCliPath: __filename,
});
const containerExec = createContainerExec(containerExecPorts);

/** A tool or a shell that the user opens in a terminal is a session that CCC Web shows as well. Ends this process if it was opened that way. */
async function openShared(folder: string, tool: string, words: string[], before: string[], profile?: string): Promise<void> {
    const named = isNamedTool(tool) ? namedProfile(tool, process.env) : undefined;
    if (named) {
        // The command itself says what is wrong with the name.
        if (named.choose || !listProfiles().includes(named.profile ?? DEFAULT_PROFILE_NAME)) return;
        profile = normalizeProfile(named.profile ?? DEFAULT_PROFILE_NAME);
    }
    const held = process.env[heldVariable] !== undefined;
    delete process.env[heldVariable];
    // Windows was never tried. Anything without a terminal of its own works as before.
    const direct = held || process.platform === "win32" || process.env[CONTAINER_ENV_KEY] === CONTAINER_ENV_VALUE
        || !process.stdin.isTTY || !process.stdout.isTTY || !staysOpen(tool, words);
    if (direct) return;
    const { sharesTerminal } = await import("./home/presentation/settings.js");
    if (!sharesTerminal()) return;
    const { openTyped } = await import("./server/composition/typed-session.js");
    const code = await openTyped({
        program: [process.execPath, ...process.execArgv, __filename], folder, before, tool, words,
        runtime: tool === "agy" ? "antigravity" : tool, profile: profile ?? DEFAULT_PROFILE_NAME,
    });
    if (code !== undefined) process.exit(code);
}

async function exec(projectPath: string, cmd: string[], options: ContainerExecOptions = {}, profile?: string): Promise<void> {
    const invocation = getRuntimeInvocation();
    // The CCC server starts agents only in the container that the user prepared.
    const prepared = process.env[preparedContainerVariable];
    delete process.env[preparedContainerVariable];
    const link = process.env[linkedCodexVariable];
    delete process.env[linkedCodexVariable];
    const tool = options.tool?.name, named = !prepared && isNamedTool(tool) ? namedProfile(tool, process.env) : undefined;
    if (named) {
        if (named.choose) throw new CccError("input", "CCC does not choose between accounts. Name one of them: " + named.choose.map(name => "CCC_PROFILE=" + name + " ccc " + tool).join(" or "));
        const wanted = normalizeProfile(named.profile ?? DEFAULT_PROFILE_NAME), name = wanted ?? DEFAULT_PROFILE_NAME;
        if (!listProfiles().includes(name)) throw new CccError("unknown-profile", `Unknown profile in ${named.variable}: ${name}. See "ccc profile list".`);
        profile = wanted;
        options.routed = true;
        console.error(`[ccc] ${tool} profile: ${name}`);
        if (named.mac) console.error("[ccc] CCC no longer hands logins of this Mac to containers. If the CLI asks for it, sign in once on its own screen. The login stays in this profile.");
    }
    const own = profile ?? DEFAULT_PROFILE_NAME;
    if (earlierLogins().includes(own) && !returnEarlierLogin(own) && tool === "codex")
        console.error("[ccc] An earlier version of CCC is still renewing the Codex login of this profile. If Codex asks for a login, start it again in a moment.");
    const ports = link && tool === "codex" ? linkedCodexPorts(containerExecPorts, link) : containerExecPorts;
    const command = prepared ? createContainerExec(preparedContainerPorts(ports, prepared)) : ports === containerExecPorts ? containerExec : createContainerExec(ports);
    const status = await runWithNativeRuntimeInvocation(invocation, () => command.exec(projectPath, cmd, options, profile));
    process.exit(status);
}

function showStatus(): void {
    ensureDockerRunning();
    console.log(`\n=== CCC Status (CLI v${CLI_VERSION}) ===\n`);

    // Image status
    if (isImageExists()) {
        const label = getImageLabel("ccc", "cli.version");
        if (label === null) {
            console.log("Image: Built locally (dev)");
        } else if (label === CLI_VERSION) {
            console.log(`Image: Registry (v${label})`);
        } else {
            console.log(`Image: Registry (v${label} -- update available: v${CLI_VERSION})`);
        }
    } else {
        console.log("Image: Not found (will auto-pull on first run)");
    }

    // List all ccc containers
    const result = runtimeSpawnSync([
            "ps",
            "-a",
            "--filter",
            "name=^ccc-",
            "--format",
            "{{.Names}}\t{{.Status}}",
        ],
        { encoding: "utf-8" },
    );
    const containers = (result.stdout ?? "").trim().split("\n")
        .filter(line => MANAGED_CONTAINER_NAME_PATTERN.test(line.split("\t")[0]));

    console.log("\nContainers:");
    if (containers.length === 0) {
        console.log("  (none)");
    } else {
        // Docker and Podman list labels in different ways, and show them alike here.
        const labels = runtimeSpawnSync(["container", "inspect", "--format", "{{.Name}}\t{{index .Config.Labels \"ccc.project.path\"}}", ...containers.map(line => line.split("\t")[0])], { encoding: "utf-8" });
        const folders = new Map((labels.stdout ?? "").split("\n").map(line => line.replace(/^\//, "").split("\t") as [string, string]));
        containers.forEach((c) => {
            const [name, statusStr] = c.split("\t"), folder = folders.get(name);
            // Parse profile from container name: ccc-{projectId}--p--{profile}
            const profileMatch = name.match(/--p--(.+)$/);
            const profileSuffix = profileMatch ? `  (profile: ${profileMatch[1]})` : "";
            // Determine running/stopped label
            const runningLabel = statusStr.toLowerCase().startsWith("up") ? "running" : "stopped";
            console.log(`  ${name}  ${runningLabel}${profileSuffix}`);
            // Letters that Docker does not allow are missing in the name.
            if (folder) console.log(`      ${terminalSafeLiteral(folder)}`);
        });
    }

    console.log("");
}

// === Worktree Handlers ===

function handleWorktreeList(cwd: string, profile?: string): void {
    const workspaces = listWorkspaces(cwd);

    if (workspaces.length === 0) {
        console.log("No workspaces found.");
        console.log(`\nCreate one with: ccc ${workspaceMark("<branch>")}`);
        return;
    }

    console.log("\n=== Workspaces ===\n");

    // Without an answer of the engine nobody knows about containers.
    let answers = false;
    try { answers = !lacksContainerRuntime() && isDockerRunning(); } catch { /* The one that CCC_RUNTIME names is not there. */ }
    for (const ws of workspaces) {
        const containerName = getContainerName(ws.path, profile);
        let status = "";
        try {
            if (answers && isContainerRunning(containerName)) {
                status = " (running)";
            } else if (answers && isContainerExists(containerName)) {
                status = " (stopped)";
            }
        } catch {
            // Docker may not be running
        }

        console.log(`  @${ws.branch}${ws.current === undefined ? "" : ws.current === "HEAD" ? "  (now on no branch)" : `  (now on branch ${ws.current})`}`);
        console.log(`    path: ${ws.path}`);
        if (status) {
            console.log(`    container: ${containerName}${status}`);
        }
    }

    console.log("");
}

/**
 * Prepare worktree workspace (create or reuse), return the workspace path.
 * Does NOT execute any command — the caller runs the standard command dispatch.
 */
/** The page changes branches and working copies of the same repositories. */
const withSourceLocks = async <T>(cwd: string, work: () => Promise<T>) =>
    (await import("./workspace/composition/shared-rules.js")).withSourceLocks(cwd, work);
/**
 * Repairs one broken worktree, and when the repair cannot merge the content, says why and
 * offers the one mechanical step that unblocks it.
 *
 * Choosing which version of a file wins is the operator's call, so ccc does not make it. What
 * it can do is move the local versions somewhere safe so the branch's versions can be checked
 * out, which loses nothing and is undone by moving them back.
 */
const admitWorkspaceContentRepair = createWorkspaceContentRepairAdmission({
    repairConfirmed: (cwd, wsPath, name, branch, confirmed) => withSourceLocks(cwd, async () => fixBrokenWorktree(cwd, wsPath, name, branch, confirmed)),
    isContentConflict: (cause): cause is WorktreeContentConflictError => cause instanceof WorktreeContentConflictError,
    report: event => {
        switch (event.kind) {
            case "outcome":
                console.log(event.fixed
                    ? `  ${event.name}: fixed (${event.afterSetAside ? "remaining content" : "content"} preserved)`
                    : `  ${event.name}: failed to fix (content unchanged)`);
                break;
            case "failure":
                console.log(`  ${event.name}: failed to fix - ${(event.cause as { message: unknown }).message}`);
                break;
            case "conflicts":
                console.log(`  ${event.name}: cannot merge - these files differ between your copy and branch '${event.branch}':`);
                for (const path of event.cause.conflicts) console.log(`      ${relative(event.cause.worktreeRoot, path)}`);
                console.log("      Nothing was changed or lost; the directory is exactly as it was.");
                console.log("      ccc can move your versions aside so the branch's versions can be checked out.");
                console.log("      Your versions stay on disk and can be moved back or merged by hand.");
                break;
            case "refusal":
                console.log(`  ${event.name}: left unrepaired (content unchanged)`);
                break;
            case "set-aside":
                console.log(`  ${event.name}: your versions moved to ${event.preserved}`);
                break;
            case "retry-failure":
                console.log(`  ${event.name}: failed to fix - ${(event.cause as { message: unknown }).message}`);
                console.log(`      Your set-aside versions remain in ${event.preserved}`);
                break;
        }
    },
    confirmConflictRepair: async () => {
        const answer = await prompt("  Move them aside and repair? (y/N) ", true);
        return answer === "y" || answer === "yes";
    },
    setAsideConflicts: (root, conflicts) => setAsideConflictingContent(root, conflicts),
});

function repairBrokenWorktree(
    cwd: string,
    wsPath: string,
    name: string,
    branch: string,
): Promise<void> {
    return admitWorkspaceContentRepair(cwd, wsPath, name, branch);
}

const workspaceOpenPresentation = createWorkspaceOpenPresentation({
    prompt: question => prompt(question, true),
    report: message => { console.log(message); return undefined; },
    reportError: message => { console.error(message); return undefined; },
    safeLiteral: text => terminalSafeLiteral(text),
    pasteable: text => pasteableArgument(text),
});
/** Finishes or undoes what a killed command left of a workspace, before anything looks at it. */
async function settleWorkspace(workspacePath: string, sourcePath?: string, removal?: { force: boolean }): Promise<boolean> {
    const workspace = resolve(workspacePath), source = sourcePath === undefined ? undefined : resolve(sourcePath);
    const left = interrupted([workspace, ...source === undefined ? [] : [source]], dirname(workspace));
    if (left.length === 0) return false;
    const { settleInterrupted } = await import("./workspace/composition/recovery.js");
    await settleInterrupted(workspace, message => { console.error(`[ccc] ${message}`); }, { source, removing: removal !== undefined, force: removal?.force });
    return left.some(record => concerns(workspace, record));
}
/** One that somebody emptied is made again. */
const hasWorkspace = (cwd: string, branch: string) => workspaceExists(cwd, branch) && !isMissingOrEmpty(getWorkspacePath(cwd, branch));
const workspaceOpen = createWorkspaceOpen({
    settle: async (path, cwd) => { await settleWorkspace(path, cwd); },
    path: (cwd, branch) => getWorkspacePath(cwd, branch),
    projectId: path => getProjectId(path),
    family: (projectId, attempt) => withProjectFamilyLifecycleLockAsync(projectId, attempt),
    validateBranch: branch => { validateBranchName(branch); return undefined; },
    exists: hasWorkspace,
    hasGitMetadata: cwd => hasGitMetadata(cwd),
    repairRoot: (path, cwd, branch) => withSourceLocks(cwd, async () => { repairWorkspaceRootOwnership(path, cwd, branch); return undefined; }),
    assertOwner: (path, cwd) => { assertWorkspaceRootOwnership(path, cwd); return undefined; },
    missingRegistration: error => error instanceof MissingWorkspaceRootRegistrationError,
    registrationPreflight: (path, cwd, branch) => {
        let fence: (() => void) | undefined;
        const possible = canRecreateMissingWorkspaceRootRegistration(path, cwd, branch, assertUnchanged => { fence = assertUnchanged; });
        const captured = fence;
        return possible ? { assertUnchanged: captured ? () => { captured(); return undefined; } : undefined } : null;
    },
    recoverRegistration: (path, cwd, branch, preflight) => withSourceLocks(cwd, async () => {
        let failure: string | undefined;
        const repaired = repairWorkspaceRootOwnership(path, cwd, branch, {
            confirmedMissingRegistration: true,
            reportFailure: reason => { failure = reason; },
            preflightFence: preflight.assertUnchanged,
        });
        return { repaired, failure };
    }),
    inspectWorkspace: path => { assertWorkspaceReady(path, spawnSync, undefined, { allowTrackedGitlinks: true }); return undefined; },
    assertWorkspace: (path, cwd, allowTrackedGitlinks) => {
        assertWorkspaceReady(path, spawnSync, cwd, { allowTrackedGitlinks });
        return undefined;
    },
    mark: branch => workspaceMark(branch),
    currentBranch: path => workspaceCurrentBranch(path),
    repairNested: (cwd, path, branch) => withSourceLocks(cwd, async () => repairWorkspace(cwd, path, branch)),
    broken: (cwd, path) => detectBrokenWorktrees(cwd, path),
    repairContent: (cwd, path, name, branch) => repairBrokenWorktree(cwd, path, name, branch),
    submoduleRepos: cwd => needsSubmoduleSetup(cwd),
    initSubmodules: cwd => withSourceLocks(cwd, async () => { initWithSubmodules(cwd); return undefined; }),
    create: (cwd, branch) => withSourceLocks(cwd, async () => { clearEmptiedWorkspace(cwd, branch); return createWorkspace(cwd, branch); }),
    damage: error => error instanceof DamagedWorkspaceMetadataError ? { message: error.message, repairs: error.repairs } : null,
    repairRegistration: repair => withSourceLocks(repair.sourcePath, async () => repairWorkspaceWorktree(repair)),
    confirm: workspaceOpenPresentation.confirm,
    report: workspaceOpenPresentation.report,
    recoveryError: workspaceOpenPresentation.recoveryError,
});

async function prepareWorktree(cwd: string, branch: string): Promise<string> {
    // Without a repository of its own a folder is copied as a whole. The home folder would take all logins along.
    if (!hasWorkspace(cwd, branch) && !hasGitMetadata(cwd)) assertProjectFolder(cwd);
    const outcome = await workspaceOpen.open(cwd, branch);
    if (outcome.kind === "refused") {
        workspaceOpenPresentation.refusal(outcome);
        process.exit(1);
    }
    return outcome.path;
}

export function withWorkspaceRemovalLifecycleLock<T>(
    projectId: string,
    force: boolean,
    operation: () => T,
    lifecycleLock: typeof withProjectFamilyLifecycleLock = withProjectFamilyLifecycleLock,
    activeSessions: typeof getActiveSessionsForProjectFamily = getActiveSessionsForProjectFamily,
): T {
    return workspaceCliRemoval.withWorkspaceRemovalLifecycleLock(projectId, force, operation, lifecycleLock, activeSessions);
}

export function listWorkspaceContainerNames(
    workspacePath: string,
    runner?: typeof spawnSync,
    cli?: string,
): string[] {
    return workspaceCliRemoval.listWorkspaceContainerNames(workspacePath, createNativeWorkspaceCliContainerRuntime(runner, cli), getContainerName);
}

export function removeWorkspaceContainerByIdentity(
    containerName: string,
    identityProbe: typeof getContainerIdentity = getContainerIdentity,
    runner?: typeof spawnSync,
    cli?: string,
    existsProbe: typeof isContainerExists = isContainerExists,
): boolean {
    return workspaceCliRemoval.removeWorkspaceContainerByIdentity(containerName, identityProbe, createNativeWorkspaceCliContainerRuntime(runner, cli), existsProbe);
}

export function removeManagedWorkspaceContainerByIdentity(
    containerName: string,
    workspacePath: string,
    identityProbe: typeof getManagedProjectContainerIdentity = getManagedProjectContainerIdentity,
    runner?: typeof spawnSync,
    cli?: string,
    existsProbe: typeof isContainerExists = isContainerExists,
): boolean {
    return workspaceCliRemoval.removeManagedWorkspaceContainerByIdentity(containerName, workspacePath, identityProbe, createNativeWorkspaceCliContainerRuntime(runner, cli), existsProbe);
}

export function removeWorkspaceContainers(
    workspacePath: string,
    listContainers: (workspacePath: string) => string[] = listWorkspaceContainerNames,
    removeContainer: (containerName: string, workspacePath: string) => boolean = removeManagedWorkspaceContainerByIdentity,
): string[] {
    return workspaceCliRemoval.removeWorkspaceContainers(workspacePath, listContainers, removeContainer);
}

export type WorkspaceContainerRemoval = {
    containerName: string;
    identity: ContainerIdentity;
};

export function prepareWorkspaceContainerRemovalPlan(
    workspacePath: string,
    listContainers: (workspacePath: string) => string[] = listWorkspaceContainerNames,
    identityProbe: (
        containerName: string,
        workspacePath: string,
    ) => ContainerIdentity | null = getManagedProjectContainerIdentity,
    existsProbe: typeof isContainerExists = isContainerExists,
): WorkspaceContainerRemoval[] {
    return workspaceCliRemoval.prepareWorkspaceContainerRemovalPlan(workspacePath, listContainers, identityProbe, existsProbe);
}

export function removePreparedWorkspaceContainers(
    plan: readonly WorkspaceContainerRemoval[],
    runner?: typeof spawnSync,
    cli?: string,
): string[] {
    return workspaceCliRemoval.removePreparedWorkspaceContainers(plan, createNativeWorkspaceCliContainerRuntime(runner, cli), isContainerExists);
}

// Extracted so it can be tested. Inline, this branch was reachable only by running the CLI,
// and the previous change to it shipped with no test at all — the suite stayed green while the
// operator was told to use a flag that could not help them. It is one line of logic; the reason
// it is a function is that a line no test can reach is a line that drifts.
// Deliberately no longer says "Use -f to force". Every refusal `removeWorkspace` produces now
// carries its own remedy, and they are not all the same one: an unreadable directory needs a
// chmod BEFORE -f, and -f refuses it until then. A standing line telling the operator to use
// -f contradicted the specific line printed directly above it — which is the same shape as
// `forceWouldNotHelp`, the flag this replaced, and the reason it existed.
export function workspaceRemovalAdvice(
    force: boolean,
    removed: readonly string[] = [],
): string {
    return workspaceRemovalPresentation.workspaceRemovalAdvice(force, removed);
}

export function workspaceRemovalCompleted(
    result: { errors: string[] },
): boolean {
    return workspaceCliRemoval.workspaceRemovalCompleted(result);
}

export function removeWorkspaceThenContainers<T extends { errors: string[] }>(
    removeWorkspaceOperation: () => T,
    removeContainersOperation: () => string[],
): { result: T; removedContainers: string[] } {
    return workspaceCliRemoval.removeWorkspaceThenContainers(removeWorkspaceOperation, removeContainersOperation);
}

const invokeWorkspaceCliRemoval = Reflect.apply;

const noContainers: WorkspaceCliContainerRuntime = { listNames: () => ({ kind: "listed", names: [] }), stop: () => undefined, remove: () => undefined };

async function handleWorktreeRemove(cwd: string, branch: string, force: boolean): Promise<void> {
    const log = (message: string): undefined => {
        const receiver = console;
        invokeWorkspaceCliRemoval(receiver.log, receiver, [message]);
        return undefined;
    };
    const error = (message: string): undefined => {
        const receiver = console;
        invokeWorkspaceCliRemoval(receiver.error, receiver, [message]);
        return undefined;
    };
    let settled = false;
    // Without Docker or Podman there is no container to remove first, and nobody has to install one to delete a folder.
    const lacksRuntime = lacksContainerRuntime();
    const removeWith = (remove: typeof removeWorkspace) => workspaceCliRemoval.createWorkspaceRemoval({
        resolveSource: sourcePath => resolve(sourcePath),
        selectWorkspacePath: () => getWorkspacePath,
        workspaceState: path => existsSync(path) ? "present" : settled ? "finished" : "missing",
        selectProjectId: () => getProjectId,
        // Held around all of this, because the look at the work before it takes a while.
        selectFamilyLock: () => (_projectId, operation) => operation(),
        selectClaims: () => getActiveSessionsForProjectFamily,
        selectOwnershipAssertion: () => (path, name, source, options) => {
            assertWorkspaceBranch(path, name, spawnSync, source, options);
            return undefined;
        },
        selectRuntimeReadiness: () => {
            const ready = ensureDockerRunning;
            return () => {
                if (!lacksRuntime) ready();
                return undefined;
            };
        },
        selectContainerName: () => getContainerName,
        selectManagedIdentity: () => getManagedProjectContainerIdentity,
        selectExists: () => isContainerExists,
        selectContainerRuntime: () => lacksRuntime ? noContainers : createNativeWorkspaceCliContainerRuntime(undefined, undefined, force),
        selectRemoveWorkspace: () => remove,
        publish: (event) => workspaceRemovalPresentation.renderWorkspaceRemovalProgress(event, force, log, error),
        selectStrandedRegistrations: () => strandedBranchRegistrations,
    })({ sourcePath: cwd, branch, force });
    let outcome: ReturnType<typeof removeWith>;
    try {
        const { withSharedRemoval } = await import("./workspace/composition/shared-rules.js");
        const { localSessionsIn } = await import("./terminal/adapters/local-sessions.js");
        const workspacePath = getWorkspacePath(resolve(cwd), branch);
        outcome = await withProjectFamilyLifecycleLockAsync(getProjectId(workspacePath), async () => {
            settled = await settleWorkspace(workspacePath, cwd, { force });
            return withSharedRemoval(cwd, workspacePath, force, localSessionsIn, refusals => removeWith((source, name, options) =>
                refusals.length > 0 ? { removed: [], errors: refusals } : removeWorkspace(source, name, options)));
        });
    } catch (failure) {
        outcome = { kind: "failed", error: failure, result: null };
    }
    if (outcome.kind === "removed") {
        try {
            if (outcome.stranded.length > 0) error(strandedBranchNotice(branch, outcome.stranded));
            return;
        } catch (presentationError) {
            outcome = { kind: "failed", error: presentationError, result: outcome.result };
        }
    }
    if (outcome.kind === "failed") {
        error(`Error: ${(outcome.error as Error).message}`);
        const removalNote = workspaceRemovalFailureNote(outcome.error, force);
        if (removalNote) error(removalNote);
    }
    const receiver = process;
    invokeWorkspaceCliRemoval(receiver.exit, receiver, [1]);
}

// The CLI adds ownership guidance to failed outcomes; the application preserves the error.
// Keep this public assertion wrapper on the same admission policy as the removal operation.
export function assertRemovableWorkspace(
    workspacePath: string,
    branch: string,
    sourcePath: string,
    spawn: typeof spawnSync = spawnSync,
): void {
    return workspaceCliRemoval.assertRemovableWorkspace(workspacePath, branch, sourcePath, (path, name, source, options) => {
        assertWorkspaceBranch(path, name, spawn, source, options);
        return undefined;
    });
}

/**
 * What is still holding the branch after a successful removal, and the commands that clear it.
 *
 * Extracted from the print site so it can be asserted directly: every defect this notice has
 * had was a defect in its TEXT, and the text was the one thing no test read. The first version
 * named `git worktree prune`, which does nothing to a locked registration. The second named
 * `git worktree unlock` with no argument, which exits 129. The third named
 * `git worktree unlock <the first locked path>` and "prune there", which fixes one repository
 * out of however many are listed and leaves the operator's next `ccc @<branch>` refusing on
 * the second — and said nothing at all about a listed repository that was stranded but not
 * locked.
 *
 * So: a command for each folder that holds the branch, unlock before remove because Git keeps a
 * locked one, never `prune`, which forgets folders this is not about, and the repository in
 * every command because `git worktree unlock` is scoped to the repository that recorded the
 * registration — run in the wrong one of the listed repositories it exits 128, and the sentence that just printed two repositories cannot say "there".
 */
export function strandedBranchNotice(
    branch: string,
    stranded: StrandedBranchRegistration[],
): string {
    return workspaceRemovalPresentation.strandedBranchNotice(branch, stranded, () => terminalSafeLiteral, () => pasteableArgument);
}

export function workspaceRemovalFailureNote(error: unknown, force: boolean): string | null {
    return workspaceRemovalPresentation.workspaceRemovalFailureNote(error, force);
}

const helpLines = (lines: [string, string][], width: number, mark = "") =>
    lines.map(([command, text]) => `    ${`ccc ${command}`.padEnd(width - 1)} ${mark}${text}`).join("\n");
const workspaceHelp = (): string => helpLines([
    [workspaceMark("<branch>"), "Create worktree workspace + run default tool"],
    [`${workspaceMark("<branch>")} --continue`, "Pass flags to worktree session"],
    [workspaceMark(""), "List all workspaces"],
    [`${workspaceMark("<branch>")} rm`, "Remove workspace (container + worktrees)"],
    [`${workspaceMark("<branch>")} rm -f`, "Force remove dirty worktrees"],
    ["--workspace <branch>", "The same as @<branch>, for shells that take the @ for themselves, like PowerShell"],
], 28);
const workspaceExamples = (): string => helpLines([
    [workspaceMark("feature"), "Create workspace + run default tool"],
    [workspaceMark("feature/login"), "Branch with / (dir name uses -)"],
    [workspaceMark(""), "List workspaces"],
    [`${workspaceMark("feature")} rm`, "Remove workspace"],
], 24, "# ");

function showHelp(): void {
    console.log(`
ccc - Claude Code Container

USAGE:
    ccc                     Run default AI tool in current project
    ccc shell               Open bash shell in current project
    ccc update [<tool>]     Update the default tool, or the named one, to its latest version
    ccc <command>           Run command in current project

TOOLS:
    ccc claude              Run Claude Code
    ccc gemini              Run Gemini CLI
    ccc agy                 Run Antigravity CLI
    ccc codex               Run Codex
    ccc agent serve         Start the local coordinator and show its private web link
    ccc agent allow         Let another computer with CCC use this one, and show the code for it
    ccc agent open <tool>   Open a Claude or Codex terminal with an inbox
    ccc agent list|graph    Show sessions or Mermaid delegation edges
    ccc opencode            Run OpenCode

PROFILES (separate Claude and Codex logins; "default" is used without CCC_PROFILE):
    CCC_PROFILE=<name> ccc      Run with profile
    CCC_CLAUDE_ACCOUNTS=work ccc claude       Same for one CLI only. Also CCC_CODEX_ACCOUNTS and CCC_AGY_ACCOUNTS.
                                Every CLI signs in on its own screen, once per profile
    ccc profile list            List all profiles
    ccc profile add <name>      Create profile
    ccc profile rm <name>       Remove profile with its sign-ins and conversations (--yes: do not ask)

WORKTREES (multi-repo workspace):
${workspaceHelp()}

CONTAINER MANAGEMENT:
    ccc stop                Stop current project's container (--force: although sessions are open)
    ccc rm                  Remove current project's container (--force: although sessions are open${process.platform === "win32" ? ", --yes: do not ask" : ""})
    ccc status              Show all containers status
    ccc docker-access [on|off]
                            Show or choose whether containers of this folder can use Docker of this computer
    ccc doctor              Health check and diagnostics
    ccc devices             Show device-lab status for this owner
    ccc devices list        List current-project device definitions
    ccc devices list --all-projects
                            List device definitions across all projects
    ccc devices create <backend> <id>
                            Create an owner-scoped device definition
    ccc devices start <id>  Start a device (Windows Sandbox defaults minimized)
    ccc devices reboot <id> Reboot a Hyper-V Windows or Linux VM
    ccc devices status <id> Show broker-owned device status
    ccc devices backends    Show device backend prerequisites
    ccc devices doctor      Device-lab diagnostics
    ccc devices smoke       Non-destructive device backend smoke checks
    ccc devices smoke --real-provider
                            Opt-in real provider readiness smoke checks
    ccc devices setup hyper-v
                            Diagnose Hyper-V host setup without changing Windows
    ccc devices setup hyper-v --confirm
                            Request elevation and enable Hyper-V; never reboots automatically
    ccc devices stop <id>   Stop a current-project device definition
    ccc devices stop <id> --force
                            Turn off a Hyper-V VM whose guest does not shut down
    ccc devices stop --all-projects
                            Stop devices across all projects
    ccc devices delete <id> Delete a current-project stopped device definition
    ccc devices delete <id> --force
                            Delete a Hyper-V VM that is still running
    ccc devices prune       Remove stopped current-project device definitions
    ccc devices prune --all-projects
                            Remove stopped definitions across all projects
    ccc devices broker status [--verbose]
    ccc labs                Show lab-runner container VM readiness
    ccc labs smoke          Non-starting lab-runner VM readiness smoke check
    ccc labs shell          Open bash in the built-in lab-runner profile
    ccc labs run <command>  Run a command in the built-in lab-runner profile
    ccc runtime             Show detected container runtime
    ccc clean               Clean stopped containers and images
    ccc clean --volumes     Also remove cached volumes
    ccc clean --all         Remove everything (including running)
    ccc clean --dry-run     Show what would be removed
    ccc clean --yes         Do not ask, for scripts

OPTIONS:
    --env KEY=VALUE         Set environment variable
    --runtime <name>        Use docker or podman for this invocation
    --default <tool>        Set default tool (claude/gemini/agy/codex/opencode)
    --default               Show current default tool
    -v, --version           Show the CCC CLI version
    -h, --help              Show this help

EXAMPLES:
    ccc                     # Run default tool in current project
    ccc claude              # Run Claude Code
    ccc gemini              # Run Gemini CLI
    ccc agy                 # Run Antigravity CLI
    ccc --continue          # Continue previous session (default tool)
    ccc shell               # Open shell in current project
    ccc npm install         # Run npm install in container
    CCC_PROFILE=work ccc    # Run with 'work' profile
    ccc --env API_KEY=xxx   # Run with custom env var
    ccc --default gemini    # Set Gemini as default tool
${workspaceExamples()}
`);
}

/** Only for the user on this computer. A container has a home of its own, so nothing in it can choose this for itself. */
function dockerAccess(folder: string, [wanted, ...rest]: string[]): number {
    if (rest.length || wanted !== undefined && wanted !== "on" && wanted !== "off") {
        console.error("Usage: ccc docker-access [on|off]");
        return 1;
    }
    if (wanted) allowHostSocket(folder, wanted === "on");
    const allowed = hostSocketAllowed(folder);
    console.log(`Docker access of containers for ${folder}: ${allowed ? "on" : "off"}`);
    if (hostSocketAlways()) console.log("CCC_DOCKER_SOCKET=1 turns it on for every folder.");
    if (allowed) console.log("Everything in such a container can control Docker of this computer, and with it reach all of your files. Use this only for projects you trust.");
    if (wanted) console.log("A container that exists already stays as it is. Copy files that you need from it, then replace it with: ccc rm");
    return 0;
}

// === Arg Parsing ===
/** Commands of ccc itself. Their options and a workspace may stand anywhere, as in `ccc rm @branch`. */
const OWN_COMMANDS = new Set(["-h", "--help", "help", "-v", "--version", "version", "--default", "stop", "rm", "status",
    "runtime", "docker-access", "doctor", "devices", "labs", "clean", "profile", "shell", "update"]);

/**
 * The workspace and the options of ccc. Everything from the first word on that names another command or an option of
 * the tool belongs to that program: `ccc npx @angular/cli` has no workspace and `ccc npx wrangler --env production` no
 * variable. `own` counts the arguments before that.
 */
export function parseArgs(args: string[]): {
    worktreeArg?: string;
    filteredArgs: string[];
    own: number;
} {
    const filteredArgs: string[] = [];
    let worktreeArg: string | undefined;
    let known = false;

    for (let i = 0; i < args.length; i++) {
        if ((args[i] === "--env" || args[i] === "--runtime") && i + 1 < args.length) {
            filteredArgs.push(args[i], args[++i]);
        } else if (args[i].startsWith("@")) {
            worktreeArg = args[i];
        } else if (/^--workspace(=|$)/.test(args[i])) {
            const branch = args[i].startsWith("--workspace=") ? args[i].slice(12) : args[i + 1]?.startsWith("-") ? undefined : args[++i];
            worktreeArg = `@${branch?.replace(/^@/, "") ?? ""}`;
        } else if (known && filteredArgs.at(-1) === "labs" && args[i] === "run") {
            // What the user runs in a lab is a program as well.
            const program = args.slice(i);
            return { worktreeArg, own: filteredArgs.length, filteredArgs: [...filteredArgs, ...program] };
        } else if (known || OWN_COMMANDS.has(args[i]) || args[i] === "--runtime") {
            known = true;
            filteredArgs.push(args[i]);
        } else {
            return { worktreeArg, own: filteredArgs.length, filteredArgs: [...filteredArgs, ...args.slice(i)] };
        }
    }

    return { worktreeArg, filteredArgs, own: filteredArgs.length };
}

export function informationalCommand(args: string[]): "help" | "version" | null {
    const { filteredArgs, own } = parseArgs(args);
    let command: string | undefined;
    for (let i = 0; i < filteredArgs.length; i += 1) {
        if ((filteredArgs[i] === "--env" || filteredArgs[i] === "--runtime") && i + 1 < filteredArgs.length) {
            i += 1;
            continue;
        }
        command = filteredArgs[i];
        break;
    }
    if (command === "-h" || command === "--help" || command === "help") return "help";
    if (command === "-v" || command === "--version" || command === "version") return "version";
    // `ccc rm --help` asks for help as well.
    if (filteredArgs.slice(0, own).some((arg, i, all) => (arg === "--help" || arg === "-h") && all[i - 1] !== "--env" && all[i - 1] !== "--runtime")) return "help";
    return null;
}

/** In PowerShell a `ccc @feature rm` without quotes arrives as `ccc rm`. Nothing tells the two apart, so the user does. */
async function meansThisFolder(folder: string, command: string, effect: string, unchanged: string): Promise<boolean> {
    if (process.platform !== "win32") return true;
    const other = `For the workspace of a branch instead: ccc ${workspaceMark("<branch>")} ${command} (PowerShell needs the quotes)`;
    if (!process.stdin.isTTY) {
        console.error(`${unchanged} \`ccc ${command}\` means ${folder}. If you want that, run: ccc ${command} --yes\n${other}`);
        return false;
    }
    console.log(`${effect}\n${other}`);
    const answer = await prompt("Proceed? [y/N] ", true);
    if (answer === "y" || answer === "yes") return true;
    console.log(unchanged);
    return false;
}

const FORCE = ["-f", "--force"];
const YES = ["--yes", "-y"];
/** What a command that deletes or stops something does not know. Nothing happens then: `ccc rm feature` without the `@` means something else. */
export function unknownArgument([command, ...rest]: string[]): string | undefined {
    const [sub, , ...further] = rest;
    if (command === "shell") return sub;
    if (command === "rm") return rest.find(arg => !FORCE.includes(arg) && !YES.includes(arg));
    if (command === "stop") return rest.find(arg => !FORCE.includes(arg));
    if (command === "clean") return rest.find(arg => !["--volumes", "--all", "--dry-run", "--yes", "-y"].includes(arg));
    if (command === "update") return sub !== undefined && !getToolByName(sub) ? sub : rest[1];
    if (command === "profile" && sub === "add") return further[0];
    if (command === "profile" && sub === "rm") return further.find(arg => !YES.includes(arg));
    return undefined;
}

/** These look after what is there already, with or without the profile that CCC_PROFILE names. */
const NEEDS_NO_PROFILE = ["profile", "doctor", "status", "clean", "runtime", "docker-access"];
/** For a branch without a workspace there is nothing that these could look at or stop. */
const NEEDS_WORKSPACE = ["stop", "status", "doctor", "clean", "profile", "runtime", "docker-access", "devices"];
const needsWorkspace = ([command, sub]: string[]) => NEEDS_WORKSPACE.includes(command)
    // These two run something in the container of the lab, which needs the folder.
    || command === "labs" && sub !== "shell" && sub !== "run";

// Move a pre-layout ~/.ccc into profiles/ and run/ (doc/common/REQ__ccc-home-layout.md).
// Host-side only: inside a ccc container ~/.ccc holds container state, not the host layout.
function migrateHostHomeLayout(preparation?: RuntimeBindHomePreparation): void {
    if (process.env[CONTAINER_ENV_KEY] === CONTAINER_ENV_VALUE) return;
    try {
        withRuntimeBindGuard(preparation ?? DATA_DIR, guard => migrateHomeLayout({
            // Sessions of an older ccc use ~/.ccc/locks even when run/locks exists.
            hasLiveSessions: () => [join(DATA_DIR, "locks"), join(DATA_DIR, "run", "locks")]
                .some((directory) => hasAnyActiveSessionsExcept(null, directory)),
            retireLegacyClipboard: retireClipboardServerFromPortFile,
            hasContainerMounts: () => hasLegacyHomeLayoutContainerMounts(guard),
        }), { waitMs: 10_000 });
    } catch (error) {
        if ((error as { code?: string }).code === "shared-mutation-lock-timeout") {
            console.error("ccc: Another ccc is creating or changing a container, so the older folders in ~/.ccc were not moved this time. They keep working.");
            return;
        }
        console.error(`ccc: ~/.ccc layout migration skipped (${(error as Error).message}); the old paths keep working.`);
    }
}

// === Main ===
export async function main(): Promise<void> {
    endWhenAsked();
    keepEndWord();
    const args = process.argv.slice(2);

    // Any other use of this word is a command of the project, as it was before CCC had agents.
    if (args[0] === "agent" && isAgentAction(args[1])) {
        if (args[2] === "--help" || args[2] === "-h") return showHelp();
        const { agentCli } = await import("./agent/presentation/cli.js");
        return agentCli(args.slice(1), __filename);
    }
    // Unified parsing: @branch and remaining args
    const { worktreeArg, filteredArgs, own } = parseArgs(args);

    // Informational commands must never validate profiles, create worktrees,
    // start containers, or reconcile the host device broker.
    const informational = informationalCommand(args);
    if (informational === "help") {
        showHelp();
        return;
    }
    if (informational === "version") {
        console.log(CLI_VERSION);
        return;
    }

    // No tool knows these. It would only say so after its container has started.
    const option = /^--(?:env(?==|$)|runtime(?==)|default(?==))/.exec(filteredArgs[own] ?? "")?.[0];
    if (option !== undefined) {
        const value = { "--env": "KEY=VALUE", "--runtime": "docker" }[option] ?? "claude";
        console.error(`Error: ${option} needs a value after a space, for example: ccc ${option} ${value}. Nothing was started.`);
        process.exit(1);
    }

    if (filteredArgs[own] === "agent" && isAgentAction(filteredArgs[own + 1])) {
        console.error("Error: Nothing may stand before `agent`, so nothing was started. Go to the folder that you mean and run there: ccc agent " + terminalSafeLiteral(filteredArgs[own + 1]));
        process.exit(1);
    }

    // Resolve the runtime before inspecting containers for layout migration.
    // An override may own stopped containers whose legacy bind paths must stay.
    const extraEnv: Record<string, string> = {};
    const cmdArgs: string[] = [];
    // The options of ccc itself, for the same command in a terminal that CCC holds.
    const ownArgs: string[] = [];
    let explicitRuntime = false;
    for (let i = 0; i < own; i++) {
        if (filteredArgs[i] === "--env" && i + 1 < own) {
            const kv = filteredArgs[++i];
            ownArgs.push("--env", kv);
            const eqIdx = kv.indexOf("=");
            if (eqIdx > 0) extraEnv[kv.slice(0, eqIdx)] = kv.slice(eqIdx + 1);
            else console.error(`[ccc] --env needs KEY=VALUE. "${kv}" was ignored.`);
        } else if (filteredArgs[i] === "--runtime" && !(cmdArgs[0] === "devices" && cmdArgs[1] === "create")) {
            // A new simulator has a --runtime of its own: the version of iOS.
            try {
                if (i + 1 >= own) throw new Error("--runtime requires docker or podman");
                setRuntimeOverride(filteredArgs[++i]);
                ownArgs.push("--runtime", filteredArgs[i]);
                explicitRuntime = true;
            } catch (e) {
                console.error((e as Error).message);
                process.exit(1);
            }
        } else {
            cmdArgs.push(filteredArgs[i]);
        }
    }
    const ownCommand = cmdArgs.length;
    cmdArgs.push(...filteredArgs.slice(own));
    if (!explicitRuntime) {
        try { parseRuntimeOverride(process.env.CCC_RUNTIME, "environment"); }
        catch (error) {
            console.error((error as Error).message);
            process.exit(1);
        }
    }
    const envOpt = Object.keys(extraEnv).length > 0 ? { env: extraEnv } : {};
    let shell = "ccc shell";

    const homePreparation = process.env[CONTAINER_ENV_KEY] === CONTAINER_ENV_VALUE
        ? undefined : prepareRuntimeBindHome(DATA_DIR);
    migrateHostHomeLayout(homePreparation);

    // Profile from CCC_PROFILE env var; "default" is the no-profile account.
    const requestedProfile = process.env.CCC_PROFILE || undefined;
    if (requestedProfile !== undefined && !validateProfileName(requestedProfile)) {
        console.error(`Error: Invalid CCC_PROFILE="${requestedProfile}". Use lowercase letters, digits, ., _, - only, with a letter or digit first.`);
        process.exit(1);
    }
    const profile = normalizeProfile(requestedProfile);
    const defaultIdx = cmdArgs.indexOf("--default");
    const asksForDefault = defaultIdx !== -1 && defaultIdx < ownCommand;
    if (profile !== undefined && !asksForDefault && !NEEDS_NO_PROFILE.includes(cmdArgs[0])) {
        if (!profileExists(profile)) {
            if (isBuiltinProfile(profile)) {
                ensureProfile(profile);
                console.log(`Auto-created built-in profile "${profile}".`);
            } else {
                console.error(`Error: Profile "${profile}" does not exist. Create it with: ccc profile add ${profile}\nOr unset CCC_PROFILE to use the default account.`);
                process.exit(1);
            }

        }
    }

    // Handle --default flag
    if (asksForDefault) {
        const nextArg = cmdArgs[defaultIdx + 1];
        if (nextArg && !nextArg.startsWith("-")) {
            if (!getToolByName(nextArg)) {
                console.error(`Unknown tool: ${nextArg}. Available: ${getAllTools().map(t => t.name).join(", ")}`);
                process.exit(1);
            }
            try {
                setDefaultToolPreference(nextArg);
            } catch (error) {
                console.error(`Error: ${(error as Error).message}`);
                process.exit(1);
            }
            console.log(`Default tool set to: ${nextArg}`);
            return;
        } else {
            console.log(`Default tool: ${getDefaultToolPreference() ?? "claude"}`);
            return;
        }
    }

    let command = cmdArgs[0];
    const unknown = unknownArgument(cmdArgs);
    if (unknown !== undefined) {
        console.error(`Error: ccc ${command} does not know "${terminalSafeLiteral(unknown)}". Nothing was changed. To see the usage: ccc --help`
            + (command === "shell" ? "\nTo run a command in the container, leave out the word shell, for example: ccc npm install" : "")
            + (command === "rm" && !unknown.startsWith("-") ? `\nTo remove the workspace of a branch: ccc ${workspaceMark(unknown)} rm` : ""));
        process.exit(1);
    }
    let cwd = process.cwd();
    let worktreeWorkspace = false;
    let expectedWorktreeSourcePath: string | undefined;

    // @ prefix → worktree workspace
    if (worktreeArg) {
        const parsed = parseWorktreeArg(worktreeArg);
        if (parsed) {
            if (parsed.branch === null) {
                await settleWorkspace(cwd);
                handleWorktreeList(cwd, profile);
                return;
            }
            requireGit();

            // ccc @branch rm [-f] — worktree-specific command
            if (command === "rm") {
                const force = cmdArgs.includes("-f") || cmdArgs.includes("--force");
                await handleWorktreeRemove(cwd, parsed.branch, force);
                return;
            }

            if (needsWorkspace(cmdArgs) && !workspaceExists(cwd, parsed.branch)) {
                console.error(`Error: There is no workspace @${terminalSafeLiteral(parsed.branch)}. Nothing was created. To see the workspaces: ccc ${workspaceMark("")}`);
                process.exit(1);
            }

            // All other commands: prepare workspace, then fall through to standard switch
            if (process.env.DEBUG) {
                console.error(`[ccc:debug] worktree: originalCwd=${cwd} branch=${parsed.branch}`);
            }
            expectedWorktreeSourcePath = cwd;
            cwd = await prepareWorktree(cwd, parsed.branch);
            worktreeWorkspace = true;
            shell = `ccc ${workspaceMark(parsed.branch)} shell`;
            // command stays as cmdArgs[0] (parseArgs already separated @branch)
        }
    } else if (interrupted([cwd], dirname(cwd)).length > 0) {
        await withProjectFamilyLifecycleLockAsync(getProjectId(cwd), () => settleWorkspace(cwd));
    }
    try {
        worktreeWorkspace ||= isWorktreeWorkspace(cwd);
    } catch (error) {
        // Without Git nobody can tell, and then that is what the user has to hear.
        requireGit();
        throw error;
    }

    switch (command) {
        case "-h":
        case "--help":
        case "help":
            showHelp();
            break;

        case "-v":
        case "--version":
        case "version":
            console.log(CLI_VERSION);
            break;

        case "stop":
            if (worktreeWorkspace) {
                runWorktreeLifecycleOperation(cwd, () => {
                    stopProjectContainer(cwd, profile, { force: cmdArgs.includes("--force") || cmdArgs.includes("-f") });
                }, withProjectFamilyLifecycleLock, assertWorkspaceReady, expectedWorktreeSourcePath);
            } else {
                stopProjectContainer(cwd, profile, { force: cmdArgs.includes("--force") || cmdArgs.includes("-f") });
            }
            break;

        case "rm":
            if (!cmdArgs.some(arg => YES.includes(arg)) && !worktreeArg
                && !await meansThisFolder(cwd, "rm", `This removes the container of ${cwd}. The project itself stays.`, "Nothing was removed.")) process.exit(1);
            if (worktreeWorkspace) {
                runWorktreeLifecycleOperation(cwd, () => {
                    removeProjectContainer(cwd, profile, { force: cmdArgs.includes("--force") || cmdArgs.includes("-f") });
                }, withProjectFamilyLifecycleLock, assertWorkspaceReady, expectedWorktreeSourcePath);
            } else {
                removeProjectContainer(cwd, profile, { force: cmdArgs.includes("--force") || cmdArgs.includes("-f") });
            }
            break;

        case "status":
            showStatus();
            break;

        case "runtime":
            console.log(formatRuntimeSummary());
            break;

        case "docker-access":
            if (cmdArgs[1] === "on" && !cmdArgs.some(arg => YES.includes(arg)) && !worktreeArg
                && !await meansThisFolder(cwd, "docker-access on", `This lets containers of ${cwd} control Docker of this computer.`, "Nothing was changed.")) process.exit(1);
            process.exit(dockerAccess(cwd, cmdArgs.slice(1).filter(arg => !YES.includes(arg))));
            break;

        case "doctor": {
            const { runDoctor } = await import("./doctor.js");
            const healthy = runDoctor(cwd, profile);
            process.exit(healthy ? 0 : 1);
            break;
        }

        case "devices": {
            const status = await devicesCliAsync(cmdArgs.slice(1), cwd, profile);
            if (cmdArgs[1] === "broker" && cmdArgs[2] === "serve" && status === 0) {
                return;
            }
            process.exit(status);
            break;
        }

        case "labs": {
            const subcommand = cmdArgs[1] || "status";
            if (subcommand === "shell") {
                ensureProfile(LAB_RUNNER_PROFILE_NAME);
                await exec(cwd, ["bash"], { ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, LAB_RUNNER_PROFILE_NAME);
                break;
            }
            if (subcommand === "run") {
                const labCommand = cmdArgs.slice(2);
                if (labCommand.length === 0) {
                    console.error("Usage: ccc labs run <command>");
                    process.exit(1);
                }
                ensureProfile(LAB_RUNNER_PROFILE_NAME);
                await exec(cwd, labCommand, { ...envOpt, shell: shell.replace(/shell$/, "labs shell"), worktreeWorkspace, expectedWorktreeSourcePath }, LAB_RUNNER_PROFILE_NAME);
                break;
            }
            const status = labsCli(cmdArgs.slice(1), cwd);
            process.exit(status);
            break;
        }

        case "clean": {
            const cleanFlags = cmdArgs.slice(1);
            const { cleanContainers } = await import("./clean.js");
            await cleanContainers({
                volumes: cleanFlags.includes("--volumes"),
                all: cleanFlags.includes("--all"),
                dryRun: cleanFlags.includes("--dry-run"),
                yes: cleanFlags.includes("--yes") || cleanFlags.includes("-y"),
            });
            break;
        }

        case "profile": {
            const sub = cmdArgs[1];
            const name = cmdArgs[2];
            switch (sub) {
                case "list": {
                    const profiles = listProfiles();
                    if (profiles.length === 0) {
                        console.log("No profiles found. Create one with: ccc profile add <name>");
                    } else {
                        console.log("\n=== Profiles ===\n");
                        for (const p of profiles) {
                            const tag = isBuiltinProfile(p) ? "  [built-in]" : "";
                            console.log(`  ${p}${tag}`);
                        }
                        console.log("");
                    }
                    break;
                }
                case "add": {
                    if (!name) {
                        console.error("Usage: ccc profile add <name>");
                        process.exit(1);
                    }
                    if (!validateProfileName(name)) {
                        console.error(`Error: Invalid profile name "${name}". Use lowercase letters, digits, ., _, - only, with a letter or digit first.`);
                        process.exit(1);
                    }
                    if (name === DEFAULT_PROFILE_NAME) {
                        console.error(`Error: "${DEFAULT_PROFILE_NAME}" is the account used without CCC_PROFILE; it always exists.`);
                        process.exit(1);
                    }
                    if (profileExists(name)) {
                        console.error(`Error: Profile "${name}" already exists.`);
                        process.exit(1);
                    }
                    // The folder of an earlier profile of this name may have been deleted by hand.
                    forgetProfile(name);
                    createProfile(name, BUILTIN_PROFILES[name]?.settings);
                    console.log(`Profile "${name}" created.`);
                    console.log(`Use with: CCC_PROFILE=${name} ccc`);
                    break;
                }
                case "rm": {
                    if (!name) {
                        console.error("Usage: ccc profile rm <name>");
                        process.exit(1);
                    }
                    if (!validateProfileName(name)) {
                        console.error(`Error: Invalid profile name "${name}". To see the profiles: ccc profile list`);
                        process.exit(1);
                    }
                    if (name === DEFAULT_PROFILE_NAME) {
                        console.error(`Error: the "${DEFAULT_PROFILE_NAME}" profile cannot be removed; it holds the credentials used without CCC_PROFILE.`);
                        process.exit(1);
                    }
                    if (!profileExists(name) && !remembersProfile(name)) {
                        console.error(`Error: Profile "${name}" does not exist. To see the profiles: ccc profile list`);
                        process.exit(1);
                    }
                    checkForgettable();
                    const refuseWhileInUse = () => {
                        const { sessions, kept } = liveSessionsOfProfile(name);
                        if (!sessions.length && !kept.length) return;
                        const container = `CCC keeps ${kept.length} container(s) of it running. In CCC, open 계정 및 설정 > 실행 환경, choose "${name}" as 컨테이너의 프로필 and press 중지.`;
                        console.error(sessions.length ? `Error: ${sessions.length} session(s) still use profile "${name}". Nothing was removed. Close them first.${kept.length ? "\n" + container : ""}`
                            : `Error: Profile "${name}" is still in use. Nothing was removed.\n${container}`);
                        process.exit(1);
                    };
                    refuseWhileInUse();
                    if (profileExists(name) && !cmdArgs.some(arg => YES.includes(arg))) {
                        // Scripts have nobody who could answer.
                        if (!process.stdin.isTTY) {
                            console.error(`Nothing was removed. This deletes the sign-ins, settings and conversations of profile "${name}". If you want that, run: ccc profile rm ${name} --yes`);
                            process.exit(1);
                        }
                        console.log(`This deletes the sign-ins, settings and conversations of profile "${name}". They cannot be brought back.`);
                        const answer = await prompt("Proceed? [y/N] ", true);
                        if (answer !== "y" && answer !== "yes") {
                            console.log("Nothing was removed.");
                            break;
                        }
                        refuseWhileInUse();
                    }
                    removeProfile(name);
                    forgetProfile(name);
                    console.log(`Profile "${name}" removed.`);
                    console.log("To remove the stopped containers that it left: ccc clean");
                    break;
                }
                default:
                    console.error("Usage: ccc profile <list|add|rm> [name]");
                    process.exit(1);
            }
            break;
        }

        case "shell":
            await openShared(cwd, "shell", [], ownArgs, profile);
            await exec(cwd, ["bash"], { ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            break;

        case "update": {
            const tool = cmdArgs[1] === undefined ? resolveTool(process.env) : getToolByName(cmdArgs[1])!;
            await exec(cwd, tool.updateCommand, { tool, ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            break;
        }

        case undefined: {
            const tool = resolveTool(process.env);
            await openShared(cwd, tool.name, [], ownArgs, profile);
            await exec(cwd, buildToolInvocation(tool, []), { tool, ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            break;
        }

        default:
            const tool = getToolByName(command);
            if (tool) {
                const toolArgs = cmdArgs.slice(1);
                await openShared(cwd, tool.name, toolArgs, ownArgs, profile);
                await exec(cwd, buildToolInvocation(tool, toolArgs), { tool, ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            } else if (command.startsWith("-")) {
                const defTool = resolveTool(process.env);
                await openShared(cwd, defTool.name, cmdArgs, ownArgs, profile);
                await exec(cwd, buildToolInvocation(defTool, cmdArgs), { tool: defTool, ...envOpt, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            } else {
                await exec(cwd, cmdArgs, { ...envOpt, shell, worktreeWorkspace, expectedWorktreeSourcePath }, profile);
            }
            break;
    }
}

/** The folder of this command. It can be deleted while a terminal is still in it. */
function enterTypedPlace(): void {
    let folder: string;
    try { folder = process.cwd(); }
    catch (error) {
        // These are about no folder.
        if (informationalCommand(process.argv.slice(2))) return;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw new CccError("not-found", `The folder of this terminal cannot be opened: ${(error as Error).message}. Nothing was started or changed. ${process.platform === "darwin"
                ? "Allow this terminal to use it in System Settings > Privacy & Security > Files and Folders, or go" : "Give yourself the right to it, or go"} to another folder, with cd, and run the same command there.`, { cause: error });
        }
        throw new CccError("not-found", "The folder of this terminal is no longer there. Nothing was started or changed. Go to a folder that exists, with cd, and run the same command there.", { cause: error });
    }
    const place = typedPlace(folder);
    if (place !== folder) process.chdir(place);
}

/** The CLI error boundary also releases claims from failed startup. */
export function runCli(): Promise<void> {
    return (async () => { enterTypedPlace(); await main(); })().catch((err) => {
        let failed: unknown = err;
        // What goes wrong while CCC ends the session is no news to the user beside the failure itself.
        try { cleanupSession(); } catch (cleanupError) { failed = new AggregateError([err, cleanupError], "A command and the end of its session failed", { cause: err }); }
        console.error(formatContainerStartupError(failed, Boolean(process.env.DEBUG), process.platform,
            all => keepFailure(failureLog(), `ccc ${process.argv[2] ?? ""}`.trim(), all) ? failureLog() : undefined));
        process.exit(1);
    });
}

let isDirectEntry = false;
if (process.argv[1]) {
    try {
        isDirectEntry = pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(__filename)).href;
    } catch {
        // Missing or unresolvable entry paths do not authorize automatic startup.
    }
}
if (isDirectEntry) void runCli();
