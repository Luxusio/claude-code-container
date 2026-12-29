import { createHash, randomBytes } from "crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join, normalize, posix, resolve } from "path";
import { readBelow, UnsafeFile } from "@ccc/safe-files";
import { containerEngineFailureHint, getRuntimeInfo, isContainerHostRemote, runtimeSpawnSync, getRuntimeInvocation, bindNativeRuntimeInvocation, runWithNativeRuntimeInvocation, selinuxRunArgs } from "../../container-runtime.js";
import { readFromEngine } from "../../runtime/adapters/engine-wait.js";
import { ContainerEngineUnavailableError } from "../../runtime/domain/container-runtime.js";
import { windowsDriveSource } from "../../runtime/domain/windows-source.js";
import { projectPathsEquivalent } from "../../utils.js";
import { proveWslBindSourceIdentity } from "../../wsl-bind-source-proof.js";
import type { LiveSourceProof, MountVerification, ObservedMountContract, RequiredMountContract } from "../../bind-mount-verification.js";
import type { ContainerMountSourceFacts, ContainerMountVerificationPorts } from "../ports/container-mount-verification.js";
import type { RuntimeBindGuard } from "../../runtime/ports/runtime-bind-authority.js";
import { beginRuntimeBindCreation, settleRuntimeBindCreation } from "../../runtime/adapters/runtime-bind-authority.js";
import { sameFile } from "../../file-identity.js";
import { mountMarker } from "../../mount-marker.js";
import { cccHome } from "../../home-layout.js";
import { createMountMarker, removeMountMarker } from "./mount-markers.js";

const CONTAINER_MANAGER_SOCKET = "/var/run/docker.sock";
const PROJECT_MOUNT_IDENTITY_LABEL = "ccc.project.mount-identity";

type DirectoryMountChallenge = {
    root: string;
    markerName: string;
    markerContent: string;
};

type MountVerificationSession = {
    directoryChallenges: Map<string, DirectoryMountChallenge>;
    containerExecReady?: boolean;
    /** What the container showed when it was asked for all places at once: the checksum by the path in it. */
    shown: Map<string, string>;
    /** A signal, for example of a closed window, ends the command in the middle of a check. */
    onExit(): void;
};

function createMountVerificationSession(): MountVerificationSession {
    const session: MountVerificationSession = {
        directoryChallenges: new Map(), shown: new Map(),
        onExit() { try { cleanupMountVerificationSession(session); } catch { /* Nobody is left to hear it. */ } },
    };
    return session;
}

function cleanupMountVerificationSession(session: MountVerificationSession): void {
    let cleanupError: unknown;
    for (const challenge of session.directoryChallenges.values()) {
        try {
            removeMountMarker(challenge.root, challenge.markerName);
        } catch (error) {
            cleanupError ??= error;
        }
    }
    session.directoryChallenges.clear();
    process.off("exit", session.onExit);
    if (cleanupError) throw cleanupError;
}

export const mountMarkerName = () => mountMarker(randomBytes(16).toString("hex"));

function getDirectoryMountChallenge(
    session: MountVerificationSession,
    expected: BindMountSourceIdentity,
    containerPath: string,
): DirectoryMountChallenge {
    const existing = session.directoryChallenges.get(containerPath);
    if (existing) return existing;
    const markerName = mountMarkerName();
    const challenge = {
        root: expected.realpath,
        markerName,
        markerContent: randomBytes(32).toString("hex"),
    };
    try { createMountMarker(challenge.root, markerName, challenge.markerContent); }
    catch (error) {
        if (["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new UnwritableFolder(expected.realpath, { cause: error });
        throw error;
    }
    if (!session.directoryChallenges.size) process.once("exit", session.onExit);
    session.directoryChallenges.set(containerPath, challenge);
    return challenge;
}

/** The user may not write into this folder, for example one of a settings manager or one on a disk that can only be read. */
class UnwritableFolder extends Error {
    constructor(readonly folder: string, options: ErrorOptions) { super(`CCC may not write into ${folder}`, options); }
}

/** Whether the container has this very folder, told without a file of CCC in it. */
function compareUnwritableFolder(containerId: string, containerPath: string, expected: BindMountSourceIdentity, readonly: boolean): LiveSourceProof {
    // Only names and numbers are asked for, and the folder may be closed for the user of the container.
    const ask = (...command: string[]) => {
        const result = readFromEngine(() => runtimeSpawnSync(["exec", "--user", "root", containerId, ...command],
            { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 }));
        const engineFailure = result.status !== 0 ? containerEngineFailureHint(result.stderr) : undefined;
        if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
        return result.error || result.signal || result.status !== 0 ? null : result.stdout ?? "";
    };
    const unavailable: LiveSourceProof = { kind: "retryable", reason: `container exec unavailable for ${containerPath}` };
    const seen = ask("stat", "-c", "%d:%i", containerPath);
    if (seen === null) return unavailable;
    if (seen.trim() === `${expected.dev}:${expected.ino}`) return { kind: "verified", via: "identity" };
    if (!isContainerHostRemote()) return { kind: "mismatch", reason: `bind source identity changed for ${containerPath}` };
    // The engine runs in a virtual machine, where the folder has other numbers. What nobody can change through the container is told by its names.
    if (!readonly) return { kind: "retryable", reason: `${containerPath} cannot be checked, because CCC may not write into ${expected.realpath}` };
    const names = ask("find", containerPath, "-mindepth", "1", "-maxdepth", "1", "-printf", "%f\\0");
    if (names === null) return unavailable;
    let own: string[];
    try { own = readdirSync(expected.realpath); }
    catch { return { kind: "retryable", reason: `${containerPath} cannot be checked, because CCC may neither write nor read ${expected.realpath}` }; }
    const sorted = (list: string[]) => JSON.stringify(list.map(name => name.normalize("NFC")).sort());
    return sorted(names.split("\0").filter(Boolean)) === sorted(own)
        ? { kind: "verified", via: "identity" }
        : { kind: "retryable", reason: `the container shows other files for ${containerPath}` };
}

/** Before an old container goes: a new one that CCC could not check would leave the user with none. */
export function assertBindSourcesCanBeProved(mounts: readonly RequiredContainerMount[]): void {
    const session = createMountVerificationSession();
    try {
        for (const { hostPath, containerPath, readonly, sourceProof } of mounts) {
            if (sourceProof?.kind !== "filesystem") continue;
            const refuse = (cause: unknown, advice: string): never => {
                throw new Error(`${cause instanceof Error ? cause.message : String(cause)}, so CCC could not check a new container with it. `
                    + `Nothing was removed. ${advice}, then try again: ${hostPath}`, { cause });
            };
            try {
                if (!lstatSync(sourceProof.identity.realpath).isDirectory()) readMountedSource(sourceProof.identity.realpath);
                else getDirectoryMountChallenge(session, sourceProof.identity, containerPath);
            } catch (error) {
                if (!(error instanceof UnwritableFolder)) refuse(error, "Make this file one that you can read");
                else if (isContainerHostRemote()) {
                    if (!readonly) refuse(error, "Give yourself the right to write into this folder");
                    try { readdirSync(sourceProof.identity.realpath); }
                    catch (failure) { refuse(failure, "Give yourself the right to read this folder"); }
                }
            }
        }
    } finally { cleanupMountVerificationSession(session); }
}

export type BindMountSourceIdentity = {
    realpath: string;
    dev: string;
    ino: string;
};

export type RequiredContainerMount = {
    hostPath: string;
    containerPath: string;
    readonly?: boolean;
    type?: "bind" | "tmpfs" | "volume";
    optional?: true;
    sourceProof?:
        | {
            kind: "filesystem";
            identity: BindMountSourceIdentity;
        }
        | {
            kind: "path";
            canonical: boolean;
            equivalentSources?: string[];
        }
        | {
            kind: "daemon";
            equivalentSources?: string[];
        };
};

export function normalizedHostPath(path: string): string {
    const normalized = normalize(resolve(path));
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function canonicalHostPath(path: string): string {
    return normalizedHostPath(realpathSync(path));
}

export function captureBindMountSourceIdentity(path: string): BindMountSourceIdentity {
    const canonical = realpathSync(path);
    const before = lstatSync(canonical, { bigint: true });
    if (before.isSymbolicLink() || (!before.isDirectory() && !before.isFile())) {
        throw new Error(`bind mount source must resolve to a real file or directory: ${path}`);
    }
    const after = lstatSync(canonical, { bigint: true });
    if (after.isSymbolicLink()
        || (!after.isDirectory() && !after.isFile())
        || !sameFile(before, after)) {
        throw new Error(`bind mount source changed while it was being validated: ${path}`);
    }
    return {
        realpath: canonical,
        dev: String(after.dev),
        ino: String(after.ino),
    };
}

function bindMountSourceIdentityMatches(
    expected: BindMountSourceIdentity,
    actual: BindMountSourceIdentity,
): boolean {
    return bindSourcePathsEquivalent(expected.realpath, actual.realpath)
        && expected.dev === actual.dev
        && expected.ino === actual.ino;
}

export function assertBindMountSourceIdentity(
    path: string,
    expected: BindMountSourceIdentity,
): void {
    if (!bindMountSourceIdentityMatches(
        expected,
        captureBindMountSourceIdentity(path),
    )) {
        throw new Error(`bind mount source identity changed: ${path}`);
    }
}

function observeBindMountSourceIdentity(
    path: string,
    expected: BindMountSourceIdentity,
): LiveSourceProof {
    let actual: BindMountSourceIdentity;
    try {
        actual = captureBindMountSourceIdentity(path);
    } catch {
        return { kind: "retryable", reason: `bind source identity is temporarily unavailable: ${path}` };
    }
    return bindMountSourceIdentityMatches(expected, actual)
        ? { kind: "verified", via: "identity" }
        : { kind: "mismatch", reason: `bind source identity changed: ${path}` };
}

function combineLiveSourceProof(
    current: LiveSourceProof,
    candidate: LiveSourceProof,
): LiveSourceProof {
    const priority: Record<LiveSourceProof["kind"], number> = {
        verified: 0,
        retryable: 1,
        mismatch: 2,
    };
    return priority[candidate.kind] > priority[current.kind] ? candidate : current;
}

export function readDirectoryMountMarker(containerId: string, markerPath: string) {
    const options = { encoding: "utf-8" as const, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" as const };
    const result = readFromEngine(() => runtimeSpawnSync(["exec", containerId, "cat", markerPath], options));
    const engineFailure = result.status !== 0 ? containerEngineFailureHint(result.stderr) : undefined;
    if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
    // Only this generated, non-secret challenge may need traversal through a
    // host-owned 0700 SSH directory. Never read keys as part of mount proof.
    if (!result.error && !result.signal && result.status !== null && result.status !== 0
        && /^\/home\/ccc\/\.ssh\/\.ccc-mount-identity-[a-f0-9]{32}$/.test(markerPath)) {
        const elevated = runtimeSpawnSync(["exec", "--user", "root", containerId, "cat", markerPath], options);
        const engineFailure = elevated.status !== 0 ? containerEngineFailureHint(elevated.stderr) : undefined;
        if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
        return elevated;
    }
    return result;
}

type DirectoryMountMarkerResult = Pick<ReturnType<typeof readDirectoryMountMarker>, "error" | "status" | "stdout">
    & { signal?: ReturnType<typeof readDirectoryMountMarker>["signal"] };

type StoppedProjectProofHelper = {
    imageId: string;
    bindGuard: RuntimeBindGuard;
    mountDestinations: readonly string[];
};

function readInheritedProjectMountMarker(containerId: string, markerPath: string, helper: StoppedProjectProofHelper): DirectoryMountMarkerResult {
    if (!/^sha256:[a-f0-9]{64}$/.test(helper.imageId) || helper.bindGuard.root !== resolve(cccHome())
        || !Array.isArray(helper.mountDestinations) || helper.mountDestinations.length === 0) {
        return { status: 1, stdout: "" };
    }
    // Inherited mounts must not replace the trusted image's executable, loader,
    // libraries or preload configuration. The helper reads no inherited code.
    for (const destination of helper.mountDestinations) {
        if (typeof destination !== "string" || /[\x00-\x1f\x7f]/.test(destination) || !destination.startsWith("/")
            || destination.includes("\\") || destination.includes("//") || pathHasTraversalSegments(destination)
            || !(/^\/project\/[^/]+(?:\/[^/]+)*$/.test(destination)
                || /^\/home\/ccc(?:\/[^/]+)*$/.test(destination)
                || /^\/run\/ccc(?:\/[^/]+)*$/.test(destination)
                || destination === "/tmp/ssh-agent.sock" || destination === "/var/run/docker.sock"
                || destination === "/run/docker.sock" || destination === "/run/ccc-device-broker-auth/owner.json")) {
            return { status: 1, stdout: "" };
        }
    }
    const invocation = getRuntimeInvocation();
    const runner = bindNativeRuntimeInvocation(invocation);
    const scratch = mkdtempSync(join(tmpdir(), "ccc-stopped-bind-helper-"));
    const cidPath = join(scratch, "cid");
    try {
        const ticket = beginRuntimeBindCreation(helper.bindGuard, invocation);
        let result: ReturnType<typeof readDirectoryMountMarker> | undefined;
        try {
            result = runner.spawnSync([
                "run", "--rm", "--pull", "never", "--cidfile", cidPath, "--network", "none", "--read-only",
                "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...selinuxRunArgs(), "--user", "0:0",
                "--workdir", "/", "--env", "LD_PRELOAD=", "--env", "LD_LIBRARY_PATH=",
                "--volumes-from", `${containerId}:ro`, "--entrypoint", "/usr/bin/cat", helper.imageId, "--", markerPath,
            ], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 4096 });
        } finally {
            // A clean --rm completion has already removed this helper. An
            // interrupted client may still have created it and needs exact cleanup.
            if (!result || result.error || result.signal || result.status !== 0) {
                try {
                    const cidFile = lstatSync(cidPath);
                    if (cidFile.isFile() && !cidFile.isSymbolicLink() && cidFile.size <= 66) {
                        const cid = readFileSync(cidPath, "utf-8").trim();
                        if (/^[a-f0-9]{64}$/.test(cid) && cid !== containerId) {
                            runner.spawnSync(["rm", "-f", cid], { timeout: 5000, killSignal: "SIGKILL", stdio: "ignore" });
                        }
                    }
                } catch { /* An uncertain helper request never grants creation settlement. */ }
            }
        }
        if (!result) return { status: 1, stdout: "" };
        if (result.error || result.signal || result.status !== 0) return result;
        // Completion settles this helper even when its nonce subsequently mismatches.
        settleRuntimeBindCreation(helper.bindGuard, ticket);
        return result;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

function readStoppedProjectMountMarker(containerId: string, markerPath: string): DirectoryMountMarkerResult {
    const directory = mkdtempSync(join(tmpdir(), "ccc-stopped-project-proof-"));
    const destination = join(directory, "marker");
    try {
        const result = runtimeSpawnSync(["cp", `${containerId}:${markerPath}`, destination], {
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            timeout: 5000,
            killSignal: "SIGKILL",
        });
        const engineFailure = result.status !== 0 ? containerEngineFailureHint(result.stderr) : undefined;
        if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
        if (result.error || result.signal || result.status !== 0) return result;
        try {
            return { status: 0, stdout: readBelow(directory, "marker", 64).toString("utf8") };
        } catch (error) {
            // The container put something else there than the marker.
            if (error instanceof UnsafeFile) return { status: 0, stdout: "" };
            throw error;
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

/** Settings and state of a tool that are mounted as one file. Those of Claude grow to several MiB with the number of projects. */
const MOUNTED_FILE_LIMIT = 64 * 1024 * 1024;
const readMountedSource = (path: string): Buffer => readBelow(dirname(path), basename(path), MOUNTED_FILE_LIMIT);
/** A guard against a wait without an end. Measured: up to 5 seconds, once more than 30. */
const LATE_VIEW_LIMIT_MS = 60_000;
/** Docker Desktop shows new content of a file at once, but cut to the size that the file had before, until it learns of the new one.
 *  Another file, or one that was replaced on the host, does not begin the same way. */
function isCutToEarlierSize(seen: unknown, current: Buffer): boolean {
    return Buffer.isBuffer(seen) && seen.length > 0 && seen.length < current.length && current.subarray(0, seen.length).equals(seen);
}

const checksum = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const shownAlready = (session: MountVerificationSession, path: string, expected: string | Buffer) => session.shown.get(path) === checksum(expected);

/** Asks the container for all its places in one command. Whatever is not shown as expected is asked for by itself afterwards, which also finds the reason. */
function showTogether(containerId: string, places: Array<{ hostPath: string; containerPath: string; identity: BindMountSourceIdentity }>, session: MountVerificationSession): undefined {
    const paths = places.flatMap(({ hostPath, containerPath, identity }) => {
        const same = () => observeBindMountSourceIdentity(hostPath, identity).kind === "verified";
        try {
            if (!same()) return [];
            if (lstatSync(identity.realpath).isFile()) return [containerPath];
            const { markerName } = getDirectoryMountChallenge(session, identity, containerPath);
            return same() ? [posix.join(containerPath, markerName)] : [];
        } catch { return []; }
    // The program writes the names of others in another way.
    }).filter(path => !/[\\\r\n]/.test(path));
    if (paths.length < 2) return undefined;
    const result = runtimeSpawnSync(["exec", containerId, "sha256sum", "--", ...paths],
        { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000, killSignal: "SIGKILL" });
    for (const line of String(result.stdout ?? "").split("\n")) {
        const [, sum, path] = /^([a-f0-9]{64}) [ *](.+)$/.exec(line) ?? [];
        if (sum && path) session.shown.set(path, sum);
    }
    return undefined;
}

function proveContainerSeesCurrentBindSource(
    containerId: string,
    hostPath: string,
    containerPath: string,
    expected: BindMountSourceIdentity,
    session: MountVerificationSession,
    finalProofAttempt = false,
    canExec: (id: string, timeoutMs: number) => boolean,
    readMarker: (id: string, path: string) => DirectoryMountMarkerResult = readDirectoryMountMarker,
    compareUnwritable?: () => LiveSourceProof,
): LiveSourceProof {
    let verification: LiveSourceProof = {
        kind: "retryable",
        reason: `bind source proof unavailable for ${containerPath}`,
    };
    try {
        const initialIdentity = observeBindMountSourceIdentity(hostPath, expected);
        if (initialIdentity.kind !== "verified") return initialIdentity;
        const observed = lstatSync(expected.realpath);
        if (observed.isSymbolicLink()) {
            return { kind: "mismatch", reason: `bind source identity changed for ${containerPath}` };
        }
        if (typeof observed.isDirectory === "function" && observed.isDirectory()) {
            const challenge = getDirectoryMountChallenge(session, expected, containerPath);
            const markerIdentity = observeBindMountSourceIdentity(hostPath, expected);
            if (markerIdentity.kind !== "verified") return markerIdentity;
            const markerPath = posix.join(containerPath, challenge.markerName);
            const result = shownAlready(session, markerPath, challenge.markerContent)
                ? { status: 0, stdout: challenge.markerContent } : readMarker(containerId, markerPath);
            let containerExecReady = false;
            if (result.error || result.signal || result.status !== 0) {
                session.containerExecReady ??= canExec(containerId, 200);
                containerExecReady = session.containerExecReady;
            }
            if (result.error || result.signal) {
                verification = { kind: "retryable", reason: `container exec unavailable for ${containerPath}` };
            } else if (result.status !== 0) {
                verification = containerExecReady && finalProofAttempt
                    ? { kind: "mismatch", reason: `bind marker is not visible for ${containerPath}` }
                    : { kind: "retryable", reason: `container exec unavailable for ${containerPath}` };
            } else if ((result.stdout ?? "") !== challenge.markerContent) {
                verification = { kind: "mismatch", reason: `bind marker content changed for ${containerPath}` };
            } else {
                verification = { kind: "verified", via: "identity" };
            }
        } else if (typeof observed.isFile === "function" && observed.isFile()) {
            let expectedContent = readMountedSource(expected.realpath);
            const fileIdentity = observeBindMountSourceIdentity(hostPath, expected);
            if (fileIdentity.kind !== "verified") return fileIdentity;
            const readMounted = () => runtimeSpawnSync(["exec", containerId, "cat", containerPath],
                {
                    encoding: null,
                    stdio: ["pipe", "pipe", "pipe"],
                    maxBuffer: MOUNTED_FILE_LIMIT + 1,
                    // Docker Desktop hands over a few MiB each second at worst.
                    timeout: 5000 + Math.ceil(expectedContent.length / (1024 * 1024)) * 1000,
                    killSignal: "SIGKILL",
                },
            );
            let result: ReturnType<typeof readMounted> | { status: 0; stdout: Buffer; stderr?: undefined; error?: undefined; signal?: undefined }
                = shownAlready(session, containerPath, expectedContent) ? { status: 0, stdout: expectedContent } : readMounted();
            // The program that starts next would read the cut file as well, so it has to wait.
            const isCut = () => result.status === 0 && isCutToEarlierSize(result.stdout, expectedContent);
            const sleeper = new Int32Array(new SharedArrayBuffer(4));
            for (const until = Date.now() + LATE_VIEW_LIMIT_MS; isCut() && Date.now() < until;) {
                Atomics.wait(sleeper, 0, 0, 200);
                expectedContent = readMountedSource(expected.realpath);
                result = readMounted();
            }
            const engineFailure = result.status !== 0 ? containerEngineFailureHint(Buffer.isBuffer(result.stderr) ? result.stderr.toString("utf8") : result.stderr) : undefined;
            if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
            let containerExecReady = false;
            if (result.error || result.signal || result.status !== 0) {
                session.containerExecReady ??= canExec(containerId, 200);
                containerExecReady = session.containerExecReady;
            }
            if (result.error || result.signal) {
                verification = { kind: "retryable", reason: `container exec unavailable for ${containerPath}` };
            } else if (result.status !== 0) {
                verification = containerExecReady && finalProofAttempt
                    ? { kind: "mismatch", reason: `bind file is not readable for ${containerPath}` }
                    : { kind: "retryable", reason: `container exec unavailable for ${containerPath}` };
            } else {
                const currentContent = readMountedSource(expected.realpath);
                if (!currentContent.equals(expectedContent)) {
                    verification = { kind: "retryable", reason: `bind source file changed during proof for ${containerPath}` };
                } else if (isCut()) {
                    verification = { kind: "retryable", reason: `the container does not show all of ${containerPath} yet` };
                } else if (!Buffer.isBuffer(result.stdout) || !result.stdout.equals(expectedContent)) {
                    verification = { kind: "mismatch", reason: `bind file content changed for ${containerPath}` };
                } else {
                    verification = { kind: "verified", via: "identity" };
                }
            }
        } else {
            verification = { kind: "mismatch", reason: `bind source type changed for ${containerPath}` };
        }
    } catch (error) {
        if (error instanceof ContainerEngineUnavailableError) throw error;
        verification = error instanceof UnwritableFolder && compareUnwritable ? compareUnwritable() : {
            kind: "retryable",
            reason: error instanceof UnsafeFile
                ? `the file for ${containerPath} cannot be checked. ${error.message}${error.trouble === "large" ? ` (more than ${MOUNTED_FILE_LIMIT / 1024 / 1024} MiB)` : ""}`
                : `bind source proof failed for ${containerPath}`,
        };
    } finally {
        const finalIdentity = observeBindMountSourceIdentity(hostPath, expected);
        verification = combineLiveSourceProof(verification, finalIdentity.kind === "verified"
            ? finalIdentity
            : {
                ...finalIdentity,
                reason: finalIdentity.kind === "mismatch"
                    ? `bind source identity changed for ${containerPath}`
                    : `bind source identity is temporarily unavailable for ${containerPath}`,
            });
    }
    return verification;
}

/** Read only a fresh project nonce from an exact stopped target, without executing its image. */
export function proveStoppedContainerProjectBindSource(
    containerId: string,
    hostPath: string,
    containerPath: string,
    expected: BindMountSourceIdentity,
    helper?: StoppedProjectProofHelper,
): LiveSourceProof {
    if (!/^[a-f0-9]{64}$/i.test(containerId) || !/^\/project\/[^/]+$/.test(containerPath)
        || pathHasTraversalSegments(containerPath)) {
        return { kind: "mismatch", reason: "stopped project proof requires an exact container and project mount" };
    }
    const invocation = getRuntimeInvocation();
    const session = createMountVerificationSession();
    try {
        if (!lstatSync(expected.realpath).isDirectory()) {
            return { kind: "mismatch", reason: "stopped project proof requires a project directory" };
        }
        return runWithNativeRuntimeInvocation(invocation, () => {
            const copied = proveContainerSeesCurrentBindSource(
                containerId, hostPath, containerPath, expected, session, true, () => false,
                readStoppedProjectMountMarker,
            );
            return copied.kind === "retryable" && helper
                ? proveContainerSeesCurrentBindSource(
                    containerId, hostPath, containerPath, expected, session, true, () => false,
                    (id, path) => readInheritedProjectMountMarker(id, path, helper),
                ) : copied;
        });
    } catch (error) {
        if (error instanceof ContainerEngineUnavailableError) throw error;
        return { kind: "retryable", reason: "stopped project bind proof is temporarily unavailable" };
    } finally {
        cleanupMountVerificationSession(session);
    }
}

export function bindMountSourceIdentityDigest(
    identity: BindMountSourceIdentity,
): string {
    return createHash("sha256")
        .update(`${identity.realpath}\0${identity.dev}\0${identity.ino}`)
        .digest("hex");
}

export function projectPathIdentityMatches(left: string, right: string): boolean {
    if (normalizedHostPath(left) === normalizedHostPath(right)) return true;
    try {
        return projectPathsEquivalent(left, right);
    } catch {
        return false;
    }
}

function windowsBindSourceIdentity(path: string): string | null {
    const slashed = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
    // Outside of Windows, /mnt/c is a folder like any other.
    const known = process.platform === "win32" || !slashed.startsWith("/mnt/") ? windowsDriveSource(slashed) : undefined;
    if (known) return known.toLowerCase();
    const drive = /^([a-z]):\/(.+)$/i.exec(slashed);
    return drive ? `${drive[1].toLowerCase()}:/${drive[2]}`.toLowerCase() : null;
}

export function bindSourcePathsEquivalent(actual: string, expected: string): boolean {
    const actualWindows = windowsBindSourceIdentity(actual);
    const expectedWindows = windowsBindSourceIdentity(expected);
    if (actualWindows || expectedWindows) return actualWindows === expectedWindows;
    return normalizedHostPath(actual) === normalizedHostPath(expected);
}

type NativeMacDockerDesktopBindSource =
    | { kind: "not-alias" }
    | { kind: "candidate"; hostPath: string }
    | { kind: "mismatch" };

function pathHasTraversalSegments(path: string): boolean {
    return path.replace(/\\/g, "/").split("/")
        .some((segment) => segment === "." || segment === "..");
}

function nativeMacDockerDesktopBindSource(path: string): NativeMacDockerDesktopBindSource {
    if (process.platform !== "darwin") return { kind: "not-alias" };
    const prefixes = ["/host_mnt", "/run/desktop/mnt/host"];
    const prefix = prefixes.find((candidate) => path.startsWith(`${candidate}/`));
    if (!prefix) return { kind: "not-alias" };
    const runtime = getRuntimeInfo();
    if (runtime.runtime !== "docker"
        || !runtime.dockerDesktop) {
        return { kind: "mismatch" };
    }
    const hostPath = path.slice(prefix.length);
    if (!hostPath.startsWith("/")
        || hostPath.startsWith("//")
        || pathHasTraversalSegments(hostPath)) {
        return { kind: "mismatch" };
    }
    return { kind: "candidate", hostPath };
}

/** The place on this computer that an engine means, which may have a name of its own for it. Nothing has to be there. */
export function hostPathOfBindSource(source: string): string {
    const mac = nativeMacDockerDesktopBindSource(source);
    if (mac.kind === "candidate") return mac.hostPath;
    return process.platform === "win32" ? windowsDriveSource(source) ?? source : source;
}

type FilesystemAliasVerification = "match" | "mismatch" | "retryable";

export function bindSourceIsTrustedFilesystemAlias(
    observedSource: string,
    hostPath: string,
    expected: BindMountSourceIdentity,
    currentImageId: () => string | null,
    bindGuard?: RuntimeBindGuard,
): FilesystemAliasVerification {
    if (pathHasTraversalSegments(observedSource)) return "mismatch";
    const nativeMacSource = nativeMacDockerDesktopBindSource(observedSource);
    if (nativeMacSource.kind === "mismatch") return "mismatch";
    const candidates = nativeMacSource.kind === "candidate"
        ? [nativeMacSource.hostPath]
        : [observedSource];
    if (candidates.some((candidate) => (
        bindSourcePathsEquivalent(candidate, hostPath)
        || bindSourcePathsEquivalent(candidate, expected.realpath)
    ))) {
        return "match";
    }
    let canonicalizationUnavailable = false;
    for (const candidate of candidates) {
        try {
            if (bindSourcePathsEquivalent(canonicalHostPath(candidate), expected.realpath)) {
                return "match";
            }
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            canonicalizationUnavailable ||= code !== "ENOENT" && code !== "ENOTDIR";
        }
    }
    // Docker Desktop may retain an opaque WSL daemon path for an older bind.
    // Resolve it by object identity, never by guessing a host path translation.
    if (/^\/run\/desktop\/mnt\/host\/wsl\/docker-desktop-bind-mounts\//.test(observedSource)) {
        const before = observeBindMountSourceIdentity(hostPath, expected);
        if (before.kind !== "verified") return before.kind === "retryable" ? "retryable" : "mismatch";
        const image = currentImageId();
        const proof = image ? proveWslBindSourceIdentity(observedSource, expected, image, bindGuard) : null;
        const after = observeBindMountSourceIdentity(hostPath, expected);
        if (after.kind !== "verified") return after.kind === "retryable" ? "retryable" : "mismatch";
        return proof === true ? "match" : proof === false ? "mismatch" : "retryable";
    }
    return canonicalizationUnavailable ? "retryable" : "mismatch";
}

function dockerDaemonIdentity(result: ReturnType<typeof runtimeSpawnSync>): string | null {
    if (result.error || result.status !== 0) return null;
    const identity = (result.stdout ?? "").toString().trim();
    return /^[^\s]{1,512}$/.test(identity) ? identity : null;
}

function containerManagerSocketTargetsCurrentDockerDaemon(containerId: string): LiveSourceProof {
    if (getRuntimeInfo().runtime !== "docker") {
        return { kind: "mismatch", reason: "container manager socket runtime changed" };
    }
    const options = {
        encoding: "utf-8" as const,
        stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
        timeout: 10_000,
        killSignal: "SIGKILL" as const,
        windowsHide: true,
    };
    const hostIdentity = dockerDaemonIdentity(runtimeSpawnSync(["info", "--format", "{{.ID}}"],
        options,
    ));
    if (!hostIdentity) {
        return { kind: "retryable", reason: "host container-manager daemon identity is unavailable" };
    }
    const mountedIdentity = dockerDaemonIdentity(runtimeSpawnSync([
            "exec",
            "--user",
            "root",
            containerId,
            "/usr/bin/docker",
            "--host",
            "unix:///var/run/docker.sock",
            "info",
            "--format",
            "{{.ID}}",
        ],
        options,
    ));
    if (!mountedIdentity) {
        return { kind: "retryable", reason: "mounted container-manager daemon identity is unavailable" };
    }
    return mountedIdentity === hostIdentity
        ? { kind: "verified", via: "daemon" }
        : { kind: "mismatch", reason: "container manager socket targets a different daemon" };
}

export type InspectedContainerMount = {
    Source: string;
    Destination: string;
    RW?: boolean;
    Type?: string;
    Name?: unknown;
};

/** Docker and Podman keep --tmpfs mounts in HostConfig.Tmpfs instead of Mounts. */
function normalizeInspectedTmpfsMounts(inspected: Record<string, unknown>): boolean {
    const hostConfig = inspected.HostConfig;
    if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) return true;
    const tmpfs = (hostConfig as Record<string, unknown>).Tmpfs;
    if (tmpfs === undefined || tmpfs === null) return true;
    if (typeof tmpfs !== "object" || Array.isArray(tmpfs)) return false;
    if (!Array.isArray(inspected.Mounts)) return false;
    const mounts = [...inspected.Mounts];
    for (const [destination, options] of Object.entries(tmpfs)) {
        if (!destination.startsWith("/") || posix.normalize(destination) !== destination
            || typeof options !== "string") return false;
        const tokens = options === "" ? [] : options.split(",");
        // Podman 4.9.3 adds private propagation and tmpfs copy-up defaults.
        // Accept only those exact spellings, preserving the other refusal gates.
        if (tokens.some((token) => !/^(?:rw|ro|exec|noexec|suid|nosuid|dev|nodev|sync|async|dirsync|atime|noatime|diratime|nodiratime|relatime|strictatime|lazytime|nolazytime|rprivate|tmpcopyup|(?:size|nr_inodes|nr_blocks)=[0-9]+[kKmMgG%]?|mode=[0-7]{3,4}|(?:uid|gid)=[0-9]+)$/.test(token))) return false;
        const access = tokens.filter((token) => token === "rw" || token === "ro");
        if (access.length > 1) return false;
        // Docker/kernel tmpfs defaults to writable when neither ro nor rw is given.
        const writable = access[0] !== "ro";
        const existing = mounts.filter((mount) => mount && typeof mount === "object"
            && mount.Destination === destination);
        if (existing.length > 0) {
            // A second representation cannot hide a conflicting mount or access mode.
            if (existing.length !== 1 || existing[0].Type !== "tmpfs"
                || existing[0].RW !== writable) return false;
        } else {
            mounts.push({ Source: "", Destination: destination, Type: "tmpfs", RW: writable });
        }
    }
    inspected.Mounts = mounts;
    return true;
}

export function inspectContainerJsonOnce(containerId: string): Record<string, unknown> | null {
    const result = readFromEngine(() => runtimeSpawnSync(["inspect", "-f", "{{json .}}", containerId],
        { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL" },
    ));
    const engineFailure = result.status !== 0 ? containerEngineFailureHint(result.stderr) : undefined;
    if (engineFailure) throw new ContainerEngineUnavailableError(engineFailure);
    if (result.error || result.status !== 0) return null;
    try {
        const inspected = JSON.parse((result.stdout ?? "").trim()) as unknown;
        if (!inspected || typeof inspected !== "object" || Array.isArray(inspected)) return null;
        const record = inspected as Record<string, unknown>;
        return normalizeInspectedTmpfsMounts(record) ? record : null;
    } catch {
        return null;
    }
}

export interface NativeContainerMountObservationContext {
    containerId: string;
    requiredMounts: RequiredContainerMount[];
    canExecContainer(id: string, timeoutMs: number): boolean;
    currentImageId(): string | null;
    bindGuard?: RuntimeBindGuard;
    withRetry(
        operation: (finalAttempt: boolean) => MountVerification,
        isRetryable: (result: MountVerification) => boolean,
    ): MountVerification;
}

/** Native evidence is retained only in this exact target/configuration closure. */
export function createNativeContainerMountObservations(context: NativeContainerMountObservationContext) {
    const invocation = getRuntimeInvocation();
    const session = createMountVerificationSession();
    const requiredByPath = new Map(context.requiredMounts.map(mount => [mount.containerPath, mount]));
    let observedByPath = new Map<string, InspectedContainerMount>();
    const requiredMounts: RequiredMountContract[] = context.requiredMounts.map(required => ({
        containerPath: required.containerPath,
        readonly: required.readonly,
        type: required.type,
        ...(required.optional ? { optional: true } : {}),
        sourceKind: required.type === "volume" ? "volume" as const : required.sourceProof?.kind ?? "none" as const,
    }));

    function requiredAt(path: string): RequiredContainerMount {
        const required = requiredByPath.get(path);
        if (!required) throw new Error(`mount observation has no required configuration: ${path}`);
        return required;
    }

    function observedAt(path: string): InspectedContainerMount {
        const observed = observedByPath.get(path);
        if (!observed) throw new Error(`mount observation has no captured source: ${path}`);
        return observed;
    }

    function decodeObservedMounts(mounts: InspectedContainerMount[]): ObservedMountContract[] {
        observedByPath = new Map();
        if (!Array.isArray(mounts)) return [{ sourceState: "invalid" }];
        return mounts.map((mount): ObservedMountContract => {
            if (!mount || typeof mount !== "object") return { sourceState: "invalid" };
            if (typeof mount.Destination === "string") observedByPath.set(mount.Destination, mount);
            return {
                containerPath: mount.Destination,
                type: mount.Type,
                writable: mount.RW,
                sourceState: typeof mount.Source !== "string" ? "invalid"
                    : mount.Source.length === 0 ? "empty" : "present",
            };
        });
    }

    function observeSource(path: string): ContainerMountSourceFacts {
        const required = requiredAt(path);
        const observed = observedAt(path);
        if (required.type === "volume") {
            return {
                kind: "volume",
                matches: Object.hasOwn(observed, "Name")
                    ? typeof observed.Name === "string" && observed.Name === required.hostPath
                    : observed.Source === required.hostPath,
            };
        }
        const proof = required.sourceProof;
        if (!proof || typeof observed.Source !== "string") return { kind: "none" };
        if (proof.kind === "filesystem") {
            const alias = bindSourceIsTrustedFilesystemAlias(
                observed.Source, required.hostPath, proof.identity, context.currentImageId,
                context.bindGuard,
            );
            return { kind: "filesystem", pathMatch: alias === "retryable" ? "unavailable" : alias };
        }
        const requireLiteralSource = proof.kind === "daemon"
            && required.hostPath !== CONTAINER_MANAGER_SOCKET && getRuntimeInfo().runtime === "docker";
        let primarySource: string;
        try {
            primarySource = proof.kind === "path" && proof.canonical
                ? canonicalHostPath(required.hostPath) : required.hostPath;
        } catch {
            return {
                kind: proof.kind,
                generalPathMatch: "unavailable",
                literalSourceMatch: observed.Source === required.hostPath,
                requireLiteralSource,
                requireDaemonProofOnMatch: false,
            };
        }
        return {
            kind: proof.kind,
            generalPathMatch: [primarySource, ...(proof.equivalentSources ?? [])]
                .some(candidate => bindSourcePathsEquivalent(observed.Source, candidate)) ? "match" : "mismatch",
            literalSourceMatch: observed.Source === required.hostPath,
            requireLiteralSource,
            requireDaemonProofOnMatch: proof.kind === "daemon"
                && bindSourcePathsEquivalent(observed.Source, "/run/host-services/docker.proxy.sock"),
        };
    }

    const ports: ContainerMountVerificationPorts = {
        observeSource,
        observeHostIdentity(path) {
            const required = requiredAt(path);
            if (required.sourceProof?.kind !== "filesystem") throw new Error(`filesystem identity not configured: ${path}`);
            return observeBindMountSourceIdentity(required.hostPath, required.sourceProof.identity);
        },
        proveFilesystem(path, finalAttempt) {
            const required = requiredAt(path);
            if (required.sourceProof?.kind !== "filesystem") throw new Error(`filesystem proof not configured: ${path}`);
            const { identity } = required.sourceProof;
            return proveContainerSeesCurrentBindSource(
                context.containerId, required.hostPath, path, identity,
                session, finalAttempt, context.canExecContainer, undefined,
                () => compareUnwritableFolder(context.containerId, path, identity, required.readonly === true),
            );
        },
        proveDaemon: () => containerManagerSocketTargetsCurrentDockerDaemon(context.containerId),
        resetAttempt: () => { session.containerExecReady = undefined; session.shown.clear(); },
        prepareFilesystems: paths => showTogether(context.containerId, paths.flatMap(path => {
            const required = requiredByPath.get(path);
            return required?.sourceProof?.kind === "filesystem" ? [{ hostPath: required.hostPath, containerPath: path, identity: required.sourceProof.identity }] : [];
        }), session),
        cleanup: () => cleanupMountVerificationSession(session),
        inspectCreated() {
            const inspected = inspectContainerJsonOnce(context.containerId) as {
                Id?: unknown;
                Mounts?: InspectedContainerMount[];
                Config?: { Labels?: Record<string, string> };
            } | null;
            if (!inspected) return { kind: "unavailable" };
            return {
                kind: "observed",
                containerId: inspected.Id,
                projectMountIdentity: inspected.Config?.Labels?.[PROJECT_MOUNT_IDENTITY_LABEL],
                mounts: decodeObservedMounts(inspected.Mounts ?? []),
            };
        },
        requiresFinalDaemonProof: () => context.requiredMounts.some(mount => (
            mount.sourceProof?.kind === "daemon" && mount.hostPath === CONTAINER_MANAGER_SOCKET
        )) && getRuntimeInfo().runtime === "docker",
        withRetry: context.withRetry,
    };
    const boundPorts: ContainerMountVerificationPorts = {
        ...ports,
        observeSource: path => runWithNativeRuntimeInvocation(invocation, () => ports.observeSource(path)),
        observeHostIdentity: path => runWithNativeRuntimeInvocation(invocation, () => ports.observeHostIdentity(path)),
        proveFilesystem: (path, finalAttempt) => runWithNativeRuntimeInvocation(invocation, () => ports.proveFilesystem(path, finalAttempt)),
        prepareFilesystems: paths => runWithNativeRuntimeInvocation(invocation, () => ports.prepareFilesystems(paths)),
        proveDaemon: () => runWithNativeRuntimeInvocation(invocation, ports.proveDaemon),
        inspectCreated: () => runWithNativeRuntimeInvocation(invocation, ports.inspectCreated),
        requiresFinalDaemonProof: () => runWithNativeRuntimeInvocation(invocation, ports.requiresFinalDaemonProof),
        withRetry: (operation, retryable) => runWithNativeRuntimeInvocation(invocation, () => ports.withRetry(operation, retryable)),
    };
    return { requiredMounts, decodeObservedMounts, ports: boundPorts };
}
