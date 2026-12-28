import { operationLimitMs, TRANSFER_USUAL_MS } from "../domain/operation-limits.mjs";
import { createQemuGuestTransferApplication } from "../application/qemu-guest-transfer.mjs";
import { createQemuGuestAccessApplication } from "../application/qemu-guest-access.mjs";
import { createQemuOwnedDataApplication } from "../application/qemu-owned-data.mjs";
import { createDeviceObservation } from "../application/device-observation.mjs";
import { readPhysicalLeases as observationPhysicalLeases } from "../state/physical-lease-store.mjs";
import { createQemuLifecycleApplication } from "../application/qemu-lifecycle.mjs";
import { guestSshInput as qemuLifecycleGuestSshInput, guestAgentInput as qemuLifecycleGuestAgentInput, validateGuestAgent as qemuLifecycleValidateGuestAgent, publicRuntime as qemuLifecyclePublicRuntime, publicGuest as qemuLifecyclePublicGuest, publicLab as qemuLifecyclePublicLab, publicMaterializedResult as qemuLifecyclePublicMaterializedResult, publicQemuArgs as qemuLifecyclePublicQemuArgs, publicExecution as qemuLifecyclePublicExecution, redactProviderString as qemuLifecycleRedactProviderString, publicReadinessProbeResult as qemuLifecyclePublicReadinessProbeResult, publicGuestExecResult } from "../domain/qemu-lifecycle.mjs";
import { createQemuImageImportApplication } from "../application/qemu-image-import.mjs";
import { createQemuImageDiskTargetApplication } from "../application/qemu-image-disk-target.mjs";
import { inferQemuImageFormat, qemuCommandTimeout, qemuTargetForLab } from "../domain/qemu-image-disk-target.mjs";
import { buildListFilesCommand, listFilesFromExecResult } from "../file-listing.mjs";
import { createHash, randomUUID } from "crypto";
import { spawn, spawnSync } from "child_process";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "path";
import { cccHome } from "../state/ccc-home.mjs";
import { ownerId as canonicalOwnerId } from "../context.mjs";
import { commitLocalOutputStage, createLocalOutputStage, populateLocalOutputStage } from "../transfer-file.mjs";
import { isSecretFileName, secretContentPattern } from "../policy/files.mjs";
import { textResult } from "../responses.mjs";
import { withOwnerDeviceOperation } from "../state/device-store.mjs";
import { readProcessIdentity, rememberOwnChild, signalOwnedRuntimeProcess } from "../state/process-identity.mjs";
import { inspectRecordedRuntime, processIsAlive } from "../adapters/recorded-runtime.mjs";
import { programFile } from "@ccc/device-lab/program-search.js";
import { waitForExpectedRuntimeExitSync } from "@ccc/device-lab/device-lab/adapters/process/runtime-exit.js";

export const DEFAULT_LAB_STATE_DIR = join(cccHome(), "labs");
export const PROVIDER_NAME = "container-qemu";
export const LINUX_VM_BACKEND = "linux-vm";
const DEFAULT_SSH_CONNECT_TIMEOUT_SEC = 5;
const DEFAULT_GUEST_EXEC_TIMEOUT_MS = 30000;
const PROVIDER_COMMAND_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_GUEST_AGENT_HEALTH_COMMAND_LENGTH = 512;
const MAX_GUEST_AGENT_PROVISION_COMMAND_LENGTH = 4096;

function nowIso(options = {}) {
    return options.now || new Date().toISOString();
}

export function ownerId(env = process.env, cwd = process.cwd()) {
    return canonicalOwnerId(env, cwd);
}

function validId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && value !== "." && value !== ".." && /^[a-zA-Z0-9._-]+$/.test(value);
}

function context(options = {}) {
    const env = options.env || process.env;
    const stateRoot = resolve(options.stateRoot || env.CCC_LAB_STATE_DIR || DEFAULT_LAB_STATE_DIR);
    const owner = options.ownerId || ownerId(env);
    const ownerRoot = join(stateRoot, "owners", owner);
    return { env, stateRoot, owner, ownerRoot };
}

function inside(root, candidate) {
    const rel = relative(resolve(root), resolve(candidate));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function ownerLabDir(ctx, labId) {
    return join(ctx.ownerRoot, "labs", labId);
}

function ownerLabPaths(ctx, labId) {
    const labDir = ownerLabDir(ctx, labId);
    return {
        labDir,
        workspaceDir: join(labDir, "workspace"),
        snapshotsDir: join(labDir, "snapshots"),
        artifactsDir: join(labDir, "artifacts"),
        exportsDir: join(ctx.ownerRoot, "exports", labId),
    };
}

function metadataPath(ctx, labId) {
    return join(ownerLabDir(ctx, labId), "lab.json");
}

function ownerImageDir(ctx, imageId) {
    return join(ctx.ownerRoot, "images", imageId);
}

function imageMetadataPath(ctx, imageId) {
    return join(ownerImageDir(ctx, imageId), "image.json");
}

function readJson(file) {
    return JSON.parse(readFileSync(file, "utf8"));
}

function writeLab(ctx, lab) {
    mkdirSync(ownerLabDir(ctx, lab.id), { recursive: true });
    writeJsonAtomically(metadataPath(ctx, lab.id), lab);
}

function writeImage(ctx, image) {
    mkdirSync(ownerImageDir(ctx, image.id), { recursive: true });
    writeJsonAtomically(imageMetadataPath(ctx, image.id), image);
}

function writeJsonAtomically(file, value) {
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
        writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, { force: true });
    }
}

function readLab(ctx, labId) {
    if (!validId(labId)) return { ok: false, error: "invalid-lab-id" };
    const file = metadataPath(ctx, labId);
    if (!existsSync(file)) return { ok: false, error: "lab-not-found", labId };
    const lab = readJson(file);
    // It ended by itself, or with its container: the record could not follow.
    const ended = lab.runtimeState === "running" && inspectQemuRuntime(lab.runtime).status === "exited";
    const paths = ownerLabPaths(ctx, labId);
    const guest = normalizeStoredGuest(ctx, lab.guest, paths);
    const diskImage = join(paths.labDir, "disks", "root.qcow2");
    const disk = lab.image?.disk ? { ...lab.image.disk, path: diskImage } : lab.image?.disk;
    return {
        ok: true,
        lab: {
            ...lab,
            ...(ended ? { runtimeState: "stopped", runtime: null } : {}),
            id: labId,
            ownerId: ctx.owner,
            guest,
            paths,
            image: { ...(lab.image || {}), diskImage, disk },
        },
    };
}

function readImage(ctx, imageId) {
    if (!validId(imageId)) return { ok: false, error: "invalid-image-id" };
    const file = imageMetadataPath(ctx, imageId);
    if (!existsSync(file)) return { ok: false, error: "base-image-not-found", imageId };
    return { ok: true, image: readJson(file) };
}

function boundedPath(ctx, value, label) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    if (typeof value !== "string" || /[\u0000-\u001f]/.test(value) || value.includes("..")) {
        return { ok: false, error: `invalid-${label}` };
    }
    const candidate = resolve(isAbsolute(value) ? value : join(ctx.stateRoot, value));
    if (!inside(ctx.stateRoot, candidate)) return { ok: false, error: `${label}-outside-lab-state-root` };
    return { ok: true, path: candidate };
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {{ok:true,path:string|null}|{ok:false,error:string}}
 */
function boundedUserPath(value, label) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    if (typeof value !== "string" || /[\u0000-\u001f]/.test(value) || value.includes("..")) {
        return { ok: false, error: `invalid-${label}` };
    }
    return { ok: true, path: value };
}

function inferImageFormat(args = {}, sourcePath = "") {
    return inferQemuImageFormat(args, sourcePath);
}

function pathInsideAny(roots, candidate) {
    return roots.some((root) => inside(root, candidate));
}

function ownerScopedSourceAllowed(ctx, candidate) {
    const ownersRoot = join(ctx.stateRoot, "owners");
    return !inside(ownersRoot, candidate) || inside(ctx.ownerRoot, candidate);
}

/** @returns {{ok:true}|{ok:false,error:string,sourcePath?:string,ancestorPath?:string}} */
function rejectSymlinkAncestors(root, candidate, label, options = {}) {
    const rootAbs = resolve(root);
    const candidateAbs = resolve(candidate);
    const rel = relative(rootAbs, candidateAbs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return { ok: false, error: `${label}-outside-lab-state-root` };
    const parts = rel.split(sep).filter(Boolean);
    let current = rootAbs;
    for (const part of parts.slice(0, -1)) {
        current = join(current, part);
        let stat;
        try {
            stat = lstatSync(current);
        } catch (error) {
            if (options.allowMissing === true && error?.code === "ENOENT") return { ok: true };
            if (["ENOENT", "ENOTDIR"].includes(error?.code)) return { ok: false, error: `${label}-not-found`, sourcePath: candidateAbs };
            throw error;
        }
        if (stat.isSymbolicLink()) return { ok: false, error: `${label}-symlink-ancestor-rejected`, sourcePath: candidateAbs, ancestorPath: current };
        if (!stat.isDirectory()) return { ok: false, error: `${label}-ancestor-not-directory`, sourcePath: candidateAbs, ancestorPath: current };
    }
    return { ok: true };
}

function resolveSshKeyPath(ctx, value) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    if (typeof value !== "string" || /[\u0000-\u001f]/.test(value) || value.includes("..")) {
        return { ok: false, error: "invalid-guest-ssh-key-path" };
    }
    const candidate = resolve(isAbsolute(value) ? value : join(ctx.ownerRoot, value));
    if (inside(ctx.stateRoot, candidate) && !inside(ctx.ownerRoot, candidate)) {
        return { ok: false, error: "guest-ssh-key-path-outside-owner-scope" };
    }
    const allowedRoots = [ctx.ownerRoot, homedir()].map((root) => resolve(root));
    if (!pathInsideAny(allowedRoots, candidate)) {
        return { ok: false, error: "guest-ssh-key-path-outside-allowed-roots" };
    }
    const root = allowedRoots.find((allowedRoot) => inside(allowedRoot, candidate));
    const ancestors = rejectSymlinkAncestors(root, candidate, "guest-ssh-key", { allowMissing: true });
    if (!ancestors.ok) return { ok: false, error: ancestors.error };
    try {
        const stat = lstatSync(candidate);
        if (stat.isSymbolicLink()) return { ok: false, error: "guest-ssh-key-symlink-rejected" };
        if (!stat.isFile()) return { ok: false, error: "guest-ssh-key-not-file" };
    } catch (error) {
        if (error?.code === "ENOENT") return { ok: false, error: "guest-ssh-key-not-found" };
        return { ok: false, error: "guest-ssh-key-stat-failed" };
    }
    return { ok: true, path: candidate };
}

function guestSshInput(args = {}){
    return qemuLifecycleGuestSshInput(args);
}

function validateGuestSsh(ctx, args = {}) {
    return qemuLifecycleApplication().validateGuestSsh(ctx, args);
}

function guestAgentInput(args = {}){
    return qemuLifecycleGuestAgentInput(args);
}

function validateGuestAgent(args = {}){
    return qemuLifecycleValidateGuestAgent(args);
}

function redactSensitiveStrings(value, sensitiveStrings = []) {
    const sensitive = sensitiveStrings.filter((entry) => typeof entry === "string" && entry.length > 0)
        .sort((left, right) => right.length - left.length);
    if (Array.isArray(value)) return value.map((entry) => redactSensitiveStrings(entry, sensitive));
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactSensitiveStrings(entry, sensitive)]));
    }
    if (typeof value !== "string") return value;
    let next = value;
    for (const entry of sensitive) {
        next = next.split(entry).join("<provider-internal>");
    }
    return next;
}

function sanitizeGuestAgentStatus(status, lab, ssh, agent) {
    if (!status || typeof status !== "object") return null;
    return redactSensitiveStrings(publicReadinessProbeResult(status), [
        ssh?.keyPath,
        lab?.paths?.labDir,
        lab?.paths?.workspaceDir,
        lab?.paths?.artifactsDir,
        lab?.paths?.snapshotsDir,
        lab?.paths?.exportsDir,
        agent?.healthCommand,
        agent?.provisionCommand,
    ]);
}

function normalizeStoredGuest(ctx, guest, paths = null) {
    if (!guest || typeof guest !== "object") return guest;
    const next = { ...guest };
    if (guest.ssh) {
        const ssh = validateGuestSsh(ctx, { guestSsh: guest.ssh });
        if (ssh.ok) next.ssh = ssh.ssh;
        else {
            next.ssh = null;
            next.sshInvalid = { error: ssh.error };
        }
    }
    if (guest.agent) {
        const agent = validateGuestAgent({ guestAgent: guest.agent });
        if (agent.ok) {
            const labForRedaction = paths ? { paths } : null;
            const lastStatus = sanitizeGuestAgentStatus(guest.agent.lastStatus, labForRedaction, next.ssh, agent.agent);
            const statusHistory = Array.isArray(guest.agent.statusHistory)
                ? guest.agent.statusHistory.map((entry) => sanitizeGuestAgentStatus(entry, labForRedaction, next.ssh, agent.agent)).filter(Boolean).slice(-50)
                : [];
            const lastProvision = sanitizeGuestAgentStatus(guest.agent.lastProvision, labForRedaction, next.ssh, agent.agent);
            const provisionHistory = Array.isArray(guest.agent.provisionHistory)
                ? guest.agent.provisionHistory.map((entry) => sanitizeGuestAgentStatus(entry, labForRedaction, next.ssh, agent.agent)).filter(Boolean).slice(-50)
                : [];
            next.agent = {
                ...agent.agent,
                lastStatus,
                statusHistory,
                lastProvision,
                provisionHistory,
            };
        }
        else {
            next.agent = null;
            next.agentInvalid = { error: agent.error };
        }
    }
    return next;
}

function validateImageSource(ctx, sourcePath, formatArgs = {}, label = "source-image") {
    const source = boundedPath(ctx, sourcePath, label);
    if (!source.ok) return source;
    if (!source.path) return { ok: false, error: `${label}-not-found`, sourcePath: source.path };
    if (!ownerScopedSourceAllowed(ctx, source.path)) return { ok: false, error: `${label}-outside-owner-scope`, sourcePath: source.path };
    const ancestors = rejectSymlinkAncestors(ctx.stateRoot, source.path, label);
    if (!ancestors.ok) return ancestors;
    let sourceStat;
    try {
        sourceStat = lstatSync(source.path);
    } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes(error?.code)) return { ok: false, error: `${label}-not-found`, sourcePath: source.path };
        throw error;
    }
    if (sourceStat.isSymbolicLink()) return { ok: false, error: `${label}-symlink-rejected`, sourcePath: source.path };
    if (!sourceStat.isFile()) return { ok: false, error: `${label}-not-file`, sourcePath: source.path };
    const format = inferImageFormat(formatArgs, source.path);
    if (!format) return { ok: false, error: "unsupported-image-format", format: formatArgs.format };
    return { ok: true, path: source.path, stat: sourceStat, format };
}

function emptyCopyPlan(sourceRoot, rootIsFile = false) {
    return { ok: true, sourceRoot, rootIsFile, files: [], totalBytes: 0, skipped: [] };
}

function secretContentMatch(absPath) {
    let text;
    try {
        text = readFileSync(absPath, "utf8");
    } catch (error) {
        return { error: "copy-source-content-scan-failed", reason: error?.code || "read-failed" };
    }
    const pattern = secretContentPattern(text);
    return pattern ? { pattern } : {};
}

function rejectSecretContent(absPath, relPath) {
    const scan = secretContentMatch(absPath);
    if (scan.error) return { ok: false, error: scan.error, path: relPath, reason: scan.reason };
    if (scan.pattern) return { ok: false, error: "copy-source-secret-content", path: relPath, pattern: scan.pattern };
    return { ok: true };
}

function collectCopyPlan(sourceRoot, policy) {
    const root = resolve(sourceRoot);
    if (!existsSync(root)) return { ok: false, error: "copy-source-not-found", sourcePath: root };
    const plan = emptyCopyPlan(root);
    // What must not be copied stays behind and is named. The rest of the folder goes.
    let firstRefusal = null;
    const skip = (refusal) => { firstRefusal ??= refusal; plan.skipped.push({ path: refusal.path, reason: refusal.error }); return { ok: true }; };
    const visit = (absPath, relPath) => {
        const name = basename(absPath);
        if (isSecretFileName(name)) return skip({ error: "copy-source-secret-looking-file", path: relPath || name });
        const stat = lstatSync(absPath);
        if (stat.isSymbolicLink()) return skip({ error: "copy-source-symlink-rejected", path: relPath || name });
        if (stat.isDirectory()) {
            const entries = readdirSync(absPath, { withFileTypes: true });
            for (const entry of entries) {
                const childAbs = join(absPath, entry.name);
                const childRel = relPath ? join(relPath, entry.name) : entry.name;
                const result = visit(childAbs, childRel);
                if (!result.ok) return result;
            }
            return { ok: true };
        }
        if (!stat.isFile()) return skip({ error: "copy-source-unsupported-file-type", path: relPath || name });
        if (stat.size > policy.maxFileBytes) return { ok: false, error: "copy-source-file-too-large", path: relPath || name, size: stat.size, maxFileBytes: policy.maxFileBytes };
        const content = rejectSecretContent(absPath, relPath || name);
        if (!content.ok) return content.error === "copy-source-secret-content" ? skip(content) : content;
        plan.files.push({ absPath, relPath: relPath || name, size: stat.size });
        plan.totalBytes += stat.size;
        if (plan.files.length > policy.maxFiles) return { ok: false, error: "copy-source-too-many-files", maxFiles: policy.maxFiles };
        if (plan.totalBytes > policy.maxTotalBytes) return { ok: false, error: "copy-source-too-large", totalBytes: plan.totalBytes, maxTotalBytes: policy.maxTotalBytes };
        return { ok: true };
    };
    const rootStat = lstatSync(root);
    if (rootStat.isSymbolicLink()) return { ok: false, error: "copy-source-symlink-rejected", path: basename(root) };
    if (rootStat.isFile()) {
        const filePlan = emptyCopyPlan(root, true);
        const name = basename(root);
        if (isSecretFileName(name)) return { ok: false, error: "copy-source-secret-looking-file", path: name };
        if (rootStat.size > policy.maxFileBytes) return { ok: false, error: "copy-source-file-too-large", path: name, size: rootStat.size, maxFileBytes: policy.maxFileBytes };
        const content = rejectSecretContent(root, name);
        if (!content.ok) return content;
        filePlan.files.push({ absPath: root, relPath: name, size: rootStat.size });
        filePlan.totalBytes = rootStat.size;
        return filePlan;
    }
    if (!rootStat.isDirectory()) return { ok: false, error: "copy-source-unsupported-file-type", path: root };
    const result = visit(root, "");
    if (!result.ok) return result;
    if (plan.files.length === 0 && plan.skipped.length > 0) return { ok: false, ...firstRefusal, skipped: plan.skipped };
    return plan;
}

function copyPlanTo(plan, destinationRoot, replace = true) {
    const destination = resolve(destinationRoot);
    if (existsSync(destination)) {
        if (!replace) return { ok: false, error: "copy-destination-exists", destinationPath: destination };
        rmSync(destination, { recursive: true, force: true });
    }
    mkdirSync(destination, { recursive: true });
    for (const file of plan.files) {
        const out = join(destination, file.relPath);
        mkdirSync(dirname(out), { recursive: true });
        copyFileSync(file.absPath, out);
    }
    return {
        ok: true,
        destinationPath: destination,
        files: plan.files.length,
        bytes: plan.totalBytes,
    };
}

const PUSH_STAGE = ".push-";

function defaultSyncCommandRunner(command, args, runOptions = {}) {
    const result = spawnSync(command, args, { cwd: runOptions.cwd, env: runOptions.env, encoding: "utf8", timeout: runOptions.timeoutMs, maxBuffer: PROVIDER_COMMAND_MAX_BUFFER_BYTES });
    const cut = result.error?.code === "ENOBUFS" ? `The command was stopped, because it wrote more than ${PROVIDER_COMMAND_MAX_BUFFER_BYTES / 1024 / 1024} MB. Have it write to a file and download that file.` : "";
    return {
        ok: result.status === 0,
        status: result.status,
        stdout: result.stdout || "",
        stderr: [result.stderr, cut].filter(Boolean).join("\n") || result.error?.message || "",
        command,
        args,
    };
}

function sshCommandPaths(env = process.env, options = {}) {
    const sshPath = options.sshPath;
    return {
        ssh: sshPath === null ? null : sshPath || programFile("ssh", env.PATH),
        scp: options.scpPath === null ? null : options.scpPath || programFile("scp", env.PATH),
    };
}

/** The key of a machine is kept with the machine. The file of the user knows it by its port only, and another
 * machine at that port would be refused as an impostor. */
function sshHostKeyArgs(lab) {
    const path = join(lab.paths.labDir, "known_hosts").replace(/%/g, "%%");
    // Between quotes a backslash is an escape for ssh.
    const file = process.platform === "win32" ? path.replace(/\\/g, "/") : path;
    return ["-o", `UserKnownHostsFile="${file}"`];
}

function sshBaseArgs(ssh, lab) {
    const args = [
        ...sshHostKeyArgs(lab),
        "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", `ConnectTimeout=${DEFAULT_SSH_CONNECT_TIMEOUT_SEC}`,
        "-p", String(ssh.port || 22),
    ];
    if (ssh.keyPath) args.push("-i", ssh.keyPath);
    args.push("--");
    return args;
}

function scpBaseArgs(ssh, lab) {
    const args = [
        ...sshHostKeyArgs(lab),
        "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", `ConnectTimeout=${DEFAULT_SSH_CONNECT_TIMEOUT_SEC}`,
        "-P", String(ssh.port || 22),
    ];
    if (ssh.keyPath) args.push("-i", ssh.keyPath);
    return args;
}

function sshDestination(ssh) {
    return `${ssh.user}@${ssh.host}`;
}

function sshSafeGuestPath(path) {
    return typeof path === "string" && /^\/[A-Za-z0-9._/-]*$/.test(path);
}

function sshRunner(options = {}) {
    return options.sshCommandRunner || defaultSyncCommandRunner;
}

function defaultSshGuestTransportRunner(transport, contextArg = {}, options = {}) {
    const lab = contextArg.lab;
    const ssh = lab?.guest?.ssh;
    if (!ssh) return null;
    if (!sshSafeGuestPath(transport.guestPath)) {
        return { ok: false, error: "guest-ssh-path-not-shell-safe" };
    }
    const paths = sshCommandPaths(contextArg.env || process.env, options);
    if (!paths.ssh || !paths.scp) {
        return { ok: false, error: "guest-ssh-transport-unavailable", missing: [!paths.ssh ? "ssh" : null, !paths.scp ? "scp" : null].filter(Boolean) };
    }
    const runner = sshRunner(options);
    const destination = sshDestination(ssh);
    if (transport.action === "push") {
        const mkdirResult = runner(paths.ssh, [...sshBaseArgs(ssh, lab), destination, `mkdir -p ${transport.file ? dirname(transport.guestPath) : transport.guestPath}`], { cwd: lab.paths.labDir, env: contextArg.env || process.env, timeoutMs: options.sshTimeoutMs || 10000 });
        if (mkdirResult?.ok !== true) return { ok: false, action: "push", step: "mkdir", result: publicGuestExecResult(mkdirResult, lab, ssh, [paths.ssh, paths.scp]) };
        const what = transport.file ? ["--", join(transport.stagedPath, transport.file), `${destination}:${transport.guestPath}`]
            : ["-r", "--", `${transport.stagedPath}/.`, `${destination}:${transport.guestPath}/`];
        const copyResult = runner(paths.scp, [...scpBaseArgs(ssh, lab), ...what], { cwd: lab.paths.labDir, env: contextArg.env || process.env, timeoutMs: options.guestTransferTimeoutMs });
        return { ok: copyResult?.ok === true, action: "push", kind: "ssh-guest-transport", result: publicGuestExecResult(copyResult, lab, ssh, [paths.ssh, paths.scp]) };
    }
    if (transport.action === "pull") {
        const what = transport.file ? ["--", `${destination}:${transport.guestPath}`] : ["-r", "--", `${destination}:${transport.guestPath}/.`];
        const copyResult = runner(paths.scp, [...scpBaseArgs(ssh, lab), ...what, `${transport.destinationPath}/`], { cwd: lab.paths.labDir, env: contextArg.env || process.env, timeoutMs: options.guestTransferTimeoutMs });
        return { ok: copyResult?.ok === true, action: "pull", kind: "ssh-guest-transport", result: publicGuestExecResult(copyResult, lab, ssh, [paths.ssh, paths.scp]) };
    }
    return { ok: false, error: "unsupported-guest-ssh-transport-action", action: transport.action };
}

function guestTransportRunnerForLab(lab, options = {}) {
    if (typeof options.guestTransportRunner === "function") return options.guestTransportRunner;
    if (lab?.guest?.ssh) return (transportArg, contextArg) => defaultSshGuestTransportRunner(transportArg, contextArg, options);
    return null;
}

function preflightGuestTransport(lab, transport, env, options = {}) {
    if (!lab?.guest?.ssh || typeof options.guestTransportRunner === "function") return { ok: true };
    if (!sshSafeGuestPath(transport.guestPath)) {
        return { ok: false, error: "guest-ssh-path-not-shell-safe" };
    }
    const paths = sshCommandPaths(env || process.env, options);
    const missing = [!paths.ssh ? "ssh" : null, !paths.scp ? "scp" : null].filter(Boolean);
    if (missing.length > 0) return { ok: false, error: "guest-ssh-transport-unavailable", missing };
    return { ok: true };
}

function boundedTimeout(value, fallback = DEFAULT_GUEST_EXEC_TIMEOUT_MS) {
    return qemuCommandTimeout(value, fallback);
}

function redactProviderString(value, lab, ssh, extraProviderPaths = []){
    return qemuLifecycleRedactProviderString(value, lab, ssh, extraProviderPaths);
}

export function labProviderStatus(options = {}) { return linuxDeviceObservation(options).discovery(); }

// Inside a ccc container that cannot run nested VMs there is no lab state volume, so
// anything written under stateRoot would land in the container layer and be lost.
function labStateUnavailable(ctx) {
    if (ctx.env.CCC_LAB_RUNNER !== "1" || ctx.env.CCC_LAB_RUNNER_STATUS === "ready") return null;
    return {
        ok: false,
        error: "lab-provider-unsupported",
        unsupportedReason: ctx.env.CCC_LAB_RUNNER_UNSUPPORTED_REASON || `lab-runner status is ${ctx.env.CCC_LAB_RUNNER_STATUS || "unset"}`,
    };
}

export function listLabs(options = {}) { return linuxDeviceObservation(options).labs({strictState:options.strictState}); }

function qemuImageDiskTargetApplication(options) {
    const ctx = context(options);
    const imagesRoot = join(ctx.ownerRoot, "images");
    return createQemuImageDiskTargetApplication({
        ownerId: ctx.owner,
        get providerCommandTimeoutMs() { return options.providerCommandTimeoutMs; },
        imagesRootExists: () => existsSync(imagesRoot),
        imageEntries: () => readdirSync(imagesRoot, { withFileTypes: true }),
        readImageMetadata: (name) => readJson(join(imagesRoot, name, "image.json")),
        readLab: (labId) => readLab(ctx, labId),
        validateImageSource: (sourcePath, format) => validateImageSource(ctx, sourcePath, { format }, "source-image"),
        validateDiskPath: (lab) => validateLabDiskPath(lab),
        diskExists: (diskPath) => existsSync(diskPath),
        providerStatus: () => labProviderStatus(options),
        createOverlay: (input, status) => {
            const args = ["create", "-f", "qcow2", "-F", input.sourceFormat, "-b", input.sourcePath, input.diskPath];
            if (input.dryRun) return { ok: true, dryRun: true, command: status.qemuImg || "qemu-img", args, providerStatus: status };
            mkdirSync(dirname(input.diskPath), { recursive: true });
            const runner = options.commandRunner || ((command, commandArgs, runOptions) => {
                const result = spawnSync(command, commandArgs, {
                    cwd: runOptions.cwd,
                    env: runOptions.env,
                    encoding: "utf8",
                    timeout: runOptions.timeoutMs,
                    maxBuffer: PROVIDER_COMMAND_MAX_BUFFER_BYTES,
                });
                return { ok: result.status === 0, status: result.status, stdout: result.stdout, stderr: result.stderr, command, args: commandArgs };
            });
            const result = runner(status.qemuImg, args, { cwd: input.labDirectory, env: options.env || process.env, timeoutMs: input.timeoutMs });
            if (!result?.ok) return { ok: false, error: "qemu-img-create-failed", result: publicExecution(result) };
            return { ok: true, command: status.qemuImg, args, result: publicExecution(result) };
        },
        now: () => nowIso(options),
        writeLab: (lab) => writeLab(ctx, lab),
        presentLab: publicLab,
        presentExecution: publicExecution,
        ownerLabs: () => listLabs(options).labs,
    });
}

export function listImages(options = {}) {
    return qemuImageDiskTargetApplication(options).listImages();
}

export function importImage(args = {}, options = {}) {
    const ctx = context(options);
    return createQemuImageImportApplication({
        ownerId: ctx.owner,
        providerName: PROVIDER_NAME,
        runnerUnavailable: () => labStateUnavailable(ctx),
        metadataExists: (imageId) => existsSync(imageMetadataPath(ctx, imageId)),
        validateSource: (sourcePath, input, label) => validateImageSource(ctx, sourcePath, input, label),
        imageDirectory: (imageId) => ownerImageDir(ctx, imageId),
        copyDestination: (directory, format) => {
            const first = join(directory, `base.${format}`);
            // Disks of machines are layers above their image. Its file is never written again.
            return existsSync(first) ? join(directory, `base-${randomUUID()}.${format}`) : first;
        },
        ensureImageDirectory: (directory) => { mkdirSync(directory, { recursive: true }); },
        copyImage: (source, destination) => {
            try { copyFileSync(source, destination, constants.COPYFILE_EXCL); }
            catch (error) { if (error?.code !== "EEXIST") rmSync(destination, { force: true }); throw error; }
        },
        removeUnused: (directory, current) => {
            let inUse;
            // A machine or an image that cannot be read may use any of them.
            try {
                // An import that was cut off left a folder without a record.
                const images = readdirSync(dirname(directory)).map(name => readImage(ctx, name)).filter(image => image.ok);
                inUse = new Set([...listLabs({ ...options, strictState: true }).labs.flatMap(lab => [lab.image?.sourceImage, lab.image?.disk?.backingPath]),
                    // Another image may have been imported from it without a copy.
                    ...images.map(image => image.image.path)]);
            }
            catch { return; }
            for (const entry of readdirSync(directory, { withFileTypes: true })) {
                const file = join(directory, entry.name);
                if (!entry.isFile() || !/^base(?:-[0-9a-f-]{36})?\.[a-z0-9]+$/.test(entry.name) || file === current || inUse.has(file)) continue;
                // One that another program holds is removed at a later import.
                try { rmSync(file, { force: true }); } catch { /* The new image is in place. */ }
            }
        },
        timestamp: () => nowIso(options),
        publishImage: (image) => writeImage(ctx, image),
    }).importImage(args);
}

function resolveBaseImage(ctx, imageId) {
    const loaded = readImage(ctx, imageId);
    if (!loaded.ok) return loaded;
    const source = validateImageSource(ctx, loaded.image.path, { format: loaded.image.format }, "base-image");
    if (!source.ok) return source;
    return { ok: true, image: { ...loaded.image, path: source.path, format: source.format, sizeBytes: source.stat.size } };
}



/** @returns {{ok:true,diskPath:string}|{ok:false,error:string,diskImage:string,ancestorPath?:string,message?:unknown}} */
function validateLabDiskPath(lab) {
    const diskPath = resolve(lab.image?.diskImage || "");
    if (!diskPath || !inside(lab.paths.labDir, diskPath)) return { ok: false, error: "disk-image-outside-lab", diskImage: diskPath };
    const ancestors = rejectSymlinkAncestors(lab.paths.labDir, diskPath, "disk-image", { allowMissing: true });
    if (!ancestors.ok) return { ok: false, error: ancestors.error, diskImage: diskPath, ancestorPath: ancestors.ancestorPath };
    try {
        const stat = lstatSync(diskPath);
        if (stat.isSymbolicLink()) return { ok: false, error: "disk-image-symlink-rejected", diskImage: diskPath };
        if (!stat.isFile()) return { ok: false, error: "disk-image-not-file", diskImage: diskPath };
    } catch (error) {
        if (error?.code !== "ENOENT") return { ok: false, error: "disk-image-stat-failed", diskImage: diskPath, message: error.message };
    }
    return { ok: true, diskPath };
}



/** @param {import('../domain/qemu-lifecycle.mjs').QemuRuntime|null|undefined} runtime
 * @returns {{status:"match"|"mismatch"|"exited"|"unavailable"}} */
function inspectQemuRuntime(runtime) {
    if (!runtime?.runtimeId || !runtime.processIdentity || typeof runtime.pid !== "number" || !Number.isInteger(runtime.pid) || runtime.pid <= 0) return { status: "unavailable" };
    const observed = inspectRecordedRuntime(runtime.processIdentity, runtime.pid);
    return { status: observed.status === "match" ? "match" : observed.status === "mismatch" ? "mismatch" : observed.status === "exited" ? "exited" : "unavailable" };
}

/** @param {import('../domain/qemu-lifecycle.mjs').QemuRuntime} runtime @param {number} timeoutMs */
function waitQemuRuntimeExit(runtime, timeoutMs) {
    const observed = waitForExpectedRuntimeExitSync(runtime.processIdentity, timeoutMs);
    return observed === "ended" ? { exited: true } : { exited: false, reason: observed === "still-running" ? "runtime-process-still-running" : "unavailable" };
}

/** Presses the power button of the machine. Its system then writes what it holds and ends QEMU.
 * @param {string} labDir */
function requestQemuPowerDown(labDir) {
    if (!existsSync(join(labDir, "qemu-monitor.sock"))) return false;
    // This call answers at once and may not wait for a socket of its own process.
    const asked = spawnSync(process.execPath, ["-e", `
        const socket = require("node:net").connect("qemu-monitor.sock");
        socket.on("error", () => process.exit(1));
        socket.on("connect", () => socket.write("system_powerdown\\n"));
        socket.on("data", chunk => { if (String(chunk).includes("(qemu)")) setTimeout(() => process.exit(0), 100); });
        setTimeout(() => process.exit(0), 1000);
    `], { cwd: labDir, stdio: "ignore", timeout: 5000 });
    return asked.status === 0;
}

function qemuLifecycleApplication(options = {}) {
    return createQemuLifecycleApplication({
        providerName: PROVIDER_NAME,
        scope: () => context(options),
        runnerUnavailable: (ctx) => labStateUnavailable(ctx),
        readLab: (ctx, id) => readLab(ctx, id),
        writeLab: (ctx, lab) => writeLab(ctx, lab),
        metadataExists: (ctx, id) => existsSync(ownerLabDir(ctx, id)) || existsSync(join(ctx.ownerRoot, "exports", id)),
        labId: () => qemuCreationId(options),
        labDirectory: (ctx, id) => ownerLabDir(ctx, id),
        allocatedPath: (...segments) => join(...segments),
        ensureDirectory: (directory) => { mkdirSync(directory, { recursive: true }); },
        removeLabDirectory: (ctx, id) => { rmSync(ownerLabDir(ctx, id), { recursive: true, force: true }); },
        resolveBaseImage: (ctx, id) => resolveBaseImage(ctx, id),
        boundedSource: (ctx, value, label) => boundedPath(ctx, value, label),
        resolveSshKey: (ctx, value) => resolveSshKeyPath(ctx, value),
        validateDisk: (lab) => validateLabDiskPath(lab),
        diskExists: (file) => existsSync(file),
        imageDiskTargetApplication: () => qemuImageDiskTargetApplication(options),
        providerStatus: () => labProviderStatus(options),
        launch: (input, ctx, status, spawned) => {
            const args = nativeQemuArgs(input);
            if (input.dryRun) return { ok: true, presentation: {}, preview: { command: status.qemu || "qemu-system-x86_64", args: publicQemuArgs(args) } };
            const runner = options.commandRunner || defaultCommandRunner;
            const runtime = (child) => ({ pid: child.pid || null, processIdentity: child.processIdentity || null, command: status.qemu, args });
            const result = runner(status.qemu, args, { cwd: input.labDirectory, env: ctx.env, spawned: (child) => spawned?.(runtime(child)) });
            const presentation = publicExecution(result);
            if (!result?.ok) return { ok: false, presentation };
            return { ok: true, runtime: runtime(result), presentation };
        },
        clock: () => nowIso(options),
        runtimeId: () => randomUUID(),
        inspectRuntime: (runtime) => inspectQemuRuntime(runtime),
        waitRuntimeExit: (runtime, timeoutMs) => waitQemuRuntimeExit(runtime, timeoutMs),
        requestPowerDown: (lab) => requestQemuPowerDown(lab.paths.labDir),
        legacyKillAvailable: () => typeof options.killProcess === "function",
        legacyKill: (pid) => { options.killProcess(pid); },
        signalRuntime: (runtime, signal) => signalOwnedRuntimeProcess(runtime, signal),
        provisionGuestAgent: ({ lab, timeoutMs }, ctx) => {
            const ssh = lab.guest.ssh;
            const agent = lab.guest.agent;
            const paths = sshCommandPaths(ctx.env, options);
            if (!paths.ssh) return {
                ok: false,
                provisioned: false,
                checks: [{ name: "guest-agent-provision", status: "fail", reason: "ssh-command-missing", agent: agent.name }],
                diagnostics: { kind: "guest-agent-provision", available: false, agent: agent.name },
            };
            const result = sshRunner(options)(paths.ssh, [...sshBaseArgs(ssh, lab), sshDestination(ssh), agent.provisionCommand], {
                cwd: lab.paths.labDir,
                env: ctx.env,
                timeoutMs: boundedTimeout(timeoutMs || options.sshTimeoutMs || 30000, 30000),
            });
            return {
                ok: result?.ok === true,
                provisioned: result?.ok === true,
                checks: [{ name: "guest-agent-provision", status: result?.ok === true ? "pass" : "fail", agent: agent.name, exitStatus: result?.status ?? null }],
                diagnostics: { kind: "guest-agent-provision", available: true, agent: agent.name, result: publicGuestExecResult(result, lab, ssh, [paths.ssh, agent.healthCommand, agent.provisionCommand]) },
            };
        },
    });
}

function qemuCreationId(options = {}) {
    return options.labId?.() ?? `linux-vm-${randomUUID()}`;
}

export function createLab(args = {}, options = {}) {
    return qemuLifecycleApplication(options).create(args);
}

export function materializeDisk(args = {}, options = {}) {
    return qemuImageDiskTargetApplication(options).materializeDisk(args);
}

export function buildQemuArgs(lab, options = {}) {
    const materializedDisk = lab.image?.disk?.path || null;
    const disk = options.preferDiskImage && materializedDisk
        ? materializedDisk
        : materializedDisk && existsSync(materializedDisk)
            ? materializedDisk
            : existsSync(lab.image.diskImage)
                ? lab.image.diskImage
                : lab.image.sourceImage;
    return nativeQemuArgs({ ownerId: lab.ownerId, labId: lab.id, memoryMb: lab.resources.memoryMb, cpus: lab.resources.cpus, labDirectory: lab.paths.labDir, diskImage: disk || null, ssh: lab.guest?.ssh ?? null });
}

/** @param {Omit<import('../ports/qemu-lifecycle.mjs').QemuLaunchInput, 'dryRun'>} input */
function nativeQemuArgs(input) {
    const args = [
        "-machine", "q35,accel=kvm:tcg",
        "-m", String(input.memoryMb),
        "-smp", String(input.cpus),
        "-name", `ccc-${input.ownerId}-${input.labId}`,
        "-display", "none",
        // It starts in this folder. The whole path is longer than a socket may have.
        "-monitor", "unix:qemu-monitor.sock,server,nowait",
        "-pidfile", join(input.labDirectory, "qemu.pid"),
    ];
    if (input.diskImage) args.push("-drive", `file=${input.diskImage},if=virtio,format=qcow2`);
    // Nothing reaches the default network of QEMU from outside. An SSH address of this computer is the way in.
    if (input.ssh && ["127.0.0.1", "localhost"].includes(input.ssh.host)) {
        args.push("-netdev", `user,id=net0,hostfwd=tcp:127.0.0.1:${input.ssh.port}-:22`, "-device", "virtio-net-pci,netdev=net0");
    }
    return args;
}

function targetForLab(lab) {
    return qemuTargetForLab(lab);
}

function publicRuntime(runtime){
    return qemuLifecyclePublicRuntime(runtime);
}

function publicGuest(guest){
    return qemuLifecyclePublicGuest(guest);
}

function publicLab(lab){
    return qemuLifecyclePublicLab(lab);
}

function publicMaterializedResult(result){
    return qemuLifecyclePublicMaterializedResult(result);
}

function publicQemuArgs(args){
    return qemuLifecyclePublicQemuArgs(args);
}

function publicExecution(result) {
    return qemuLifecyclePublicExecution(result);
}

function publicReadinessProbeResult(result){
    return qemuLifecyclePublicReadinessProbeResult(result);
}

/** How long QEMU has to refuse its arguments, its disk or its network. */
const QEMU_REFUSAL_MS = 1000;

function defaultCommandRunner(command, args, runOptions) {
    const log = join(runOptions.cwd, "qemu.log"), output = openSync(log, "w", 0o600);
    let child;
    try { child = spawn(command, args, { cwd: runOptions.cwd, env: runOptions.env, detached: true, stdio: ["ignore", output, output] }); }
    finally { closeSync(output); }
    const said = () => readFileSync(log, "utf8").slice(-4000);
    const processIdentity = readProcessIdentity(child.pid);
    if (!processIdentity) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* process already exited */ }
        return { ok: false, error: "runtime-process-identity-unavailable", stderr: said(), command, args };
    }
    rememberOwnChild(child, processIdentity);
    child.unref();
    try { runOptions.spawned?.({ pid: child.pid, processIdentity }); }
    catch (error) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* process already exited */ }
        throw error;
    }
    if (waitForExpectedRuntimeExitSync(processIdentity, QEMU_REFUSAL_MS) === "ended") {
        return { ok: false, error: "runtime-process-ended", stderr: said(), command, args };
    }
    return { ok: true, pid: child.pid, processIdentity, command, args };
}



export function startLab(args = {}, options = {}) {
    return qemuLifecycleApplication(options).start(args);
}

export function rebootLab(args = {}, options = {}) {
    return qemuLifecycleApplication(options).reboot(args);
}

export function listTargets(args = {}, options = {}) {
    return qemuImageDiskTargetApplication(options).listTargets(args);
}

export function probeReadiness(args = {}, options = {}) {
    return qemuGuestAccessApplication(options).probeReadiness(args);
}

export function inspectLab(args = {}, options = {}) {
    return qemuGuestAccessApplication(options).inspectLab(args);
}

export function openSession(args = {}, options = {}) {
    return qemuGuestAccessApplication(options).openSession(args);
}

export function stopLab(args = {}, options = {}) {
    return qemuLifecycleApplication(options).stop(args);
}

export function deleteLab(args = {}, options = {}) {
    return qemuLifecycleApplication(options).delete(args);
}

export function snapshotLab(action, args = {}, options = {}) {
    return qemuOwnedDataApplication(options).snapshotLab(action, args);
}

export function syncWorkspace(args = {}, options = {}) {
    return qemuOwnedDataApplication(options).syncWorkspace(args);
}

function resolveGuestPullDestination(lab, destinationPath) {
    const artifactsDir = resolve(lab.paths.artifactsDir);
    const parsed = boundedUserPath(destinationPath, "destination-path");
    if (!parsed.ok) return parsed;
    const candidate = resolve(isAbsolute(parsed.path) ? parsed.path : join(artifactsDir, parsed.path));
    if (!inside(artifactsDir, candidate)) {
        return { ok: false, error: "guest-pull-destination-outside-artifacts", destinationPath: candidate, allowedRoots: [artifactsDir] };
    }
    const ancestors = rejectSymlinkAncestors(artifactsDir, candidate, "guest-pull-destination", { allowMissing: true });
    if (!ancestors.ok) return { ok: false, error: ancestors.error, destinationPath: candidate, ancestorPath: ancestors.ancestorPath };
    try {
        const stat = lstatSync(candidate);
        if (stat.isSymbolicLink()) return { ok: false, error: "guest-pull-destination-symlink-rejected", destinationPath: candidate };
    } catch (error) {
        if (error?.code !== "ENOENT") return { ok: false, error: "guest-pull-destination-stat-failed", destinationPath: candidate, message: error.message };
    }
    return { ok: true, destinationPath: candidate };
}

export function exportArtifacts(args = {}, options = {}) {
    return qemuOwnedDataApplication(options).exportArtifacts(args);
}

function guestTransferLimitMs(args, options) {
    return operationLimitMs(args.helperTimeoutMs ?? args.timeoutMs ?? options.sshTimeoutMs, TRANSFER_USUAL_MS);
}

export function guestPush(args = {}, options = {}) {
    return qemuGuestTransferApplication({ ...options, guestTransferTimeoutMs: guestTransferLimitMs(args, options) }).push(args);
}

export function guestPull(args = {}, options = {}) {
    return qemuGuestTransferApplication({ ...options, guestTransferTimeoutMs: guestTransferLimitMs(args, options) }).pull(args);
}

export function guestExec(args = {}, options = {}) {
    return qemuGuestAccessApplication(options).guestExec(args);
}

export function guestAgentStatus(args = {}, options = {}) {
    return qemuGuestAccessApplication(options).guestAgentStatus(args);
}

export function guestAgentProvision(args = {}, options = {}) {
    return qemuLifecycleApplication(options).provisionGuestAgent(args);
}

export const LINUX_VM_CAPABILITIES = [
    "device_list_files",
    "device_inventory",
    "device_create",
    "device_delete",
    "device_start",
    "device_stop",
    "device_status",
    "device_exec",
    "device_upload",
    "device_download",
    "device_snapshot_list",
    "device_snapshot_create",
    "device_snapshot_restore",
    "device_snapshot_delete",
    "device_image_list",
    "device_image_import",
    "device_disk_materialize",
    "device_reboot",
    "device_target_list",
    "device_readiness_probe",
    "device_session_open",
    "device_workspace_sync",
    "device_artifacts_export",
    "device_guest_agent_status",
    "device_guest_agent_provision",
];

function deviceFromLab(lab) {
    return {
        ...lab,
        deviceId: lab.id,
        backend: LINUX_VM_BACKEND,
        provider: lab.provider || PROVIDER_NAME,
        capabilities: LINUX_VM_CAPABILITIES,
    };
}

function deviceResult(result) {
    if (!result || typeof result !== "object") return result;
    const next = { ...result, backend: LINUX_VM_BACKEND };
    if (result.lab) next.device = deviceFromLab(result.lab);
    if (Array.isArray(result.labs)) next.devices = result.labs.map(deviceFromLab);
    return next;
}

function linuxVmMcpResult(result) {
    const value = deviceResult(result);
    return textResult(value?.ok !== false, JSON.stringify(value, null, 2));
}

function linuxVmArgs(args = {}) {
    const { deviceId, localPath, remotePath, ...rest } = args;
    return {
        ...rest,
        ...(deviceId ? { labId: deviceId } : {}),
        ...(localPath ? { sourcePath: localPath } : {}),
        ...(remotePath ? { guestPath: remotePath } : {}),
    };
}

function ownsLinuxVm(args = {}, options = {}) {
    if (args.backend === LINUX_VM_BACKEND) return true;
    if (typeof args.deviceId !== "string") return false;
    return listLabs(options).labs.some((lab) => lab.id === args.deviceId);
}

export function linuxVmBackend(options = {}) { return linuxDeviceObservation(options).backend(); }

export function listLinuxVmDevices(options = {}) { return linuxDeviceObservation(options).owned({strictState:options.strictState}); }

/** One file of the guest under a name of the user, like in every other backend. It is checked before it gets there. */
function downloadFile(args, localPath, options) {
    const stage = createLocalOutputStage(localPath, { label: "download-local-path" });
    if (!stage.ok) return stage;
    try {
        const pulled = guestPull({ ...args, file: true }, options);
        if (!pulled.ok || pulled.dryRun) return pulled;
        const { destinationPath, file } = pulled.transport;
        try {
            const staged = populateLocalOutputStage(join(destinationPath, file), stage);
            if (!staged.ok) return staged;
            const saved = commitLocalOutputStage(stage, { label: "download-local-path" });
            return saved.ok ? { ...pulled, localPath: saved.path, bytes: saved.bytes } : saved;
        } finally { rmSync(destinationPath, { recursive: true, force: true }); }
    } finally { stage.cleanup(); }
}

function handleLinuxVmToolUnlocked(name, args = {}, options = {}, admittedLabId) {
    const linuxArgs = linuxVmArgs(args);
    if (name === "device_inventory") {const value=linuxDeviceObservation(options).inventory(args);return value===undefined?undefined:textResult(true,JSON.stringify(value,null,2));}
    if (name === "device_create") {
        if (args.backend !== LINUX_VM_BACKEND) return undefined;
        return linuxVmMcpResult(qemuLifecycleApplication(options).create(linuxArgs, admittedLabId));
    }
    if (!ownsLinuxVm(args, options)) return undefined;

    let result;
    if (name === "device_status") {
        result = inspectLab(linuxArgs, options);
    } else if (name === "device_start") result = startLab(linuxArgs, options);
    else if (name === "device_stop") result = stopLab(linuxArgs, options);
    else if (name === "device_delete") result = deleteLab(linuxArgs, options);
    else if (name === "device_reboot") result = rebootLab(linuxArgs, options);
    else if (name === "device_disk_materialize") result = materializeDisk(linuxArgs, options);
    else if (name === "device_snapshot_list") result = snapshotLab("list", linuxArgs, options);
    else if (name === "device_snapshot_create") result = snapshotLab("create", linuxArgs, options);
    else if (name === "device_snapshot_restore") result = snapshotLab("restore", linuxArgs, options);
    else if (name === "device_snapshot_delete") result = snapshotLab("delete", linuxArgs, options);
    else if (name === "device_target_list") result = listTargets(linuxArgs, options);
    else if (name === "device_readiness_probe") result = probeReadiness(linuxArgs, options);
    else if (name === "device_session_open") result = openSession(linuxArgs, options);
    else if (name === "device_workspace_sync") result = syncWorkspace(linuxArgs, options);
    else if (name === "device_artifacts_export") result = exportArtifacts(linuxArgs, options);
    else if (name === "device_list_files") return listFilesFromExecResult(linuxVmMcpResult(guestExec({ ...linuxArgs, command: buildListFilesCommand("linux-vm", args), timeoutMs: 30000 }, options)), args);
    else if (name === "device_exec") result = guestExec({ ...linuxArgs, timeoutMs: args.helperTimeoutMs ?? args.timeoutMs }, options);
    else if (name === "device_upload") result = guestPush(linuxArgs, options);
    else if (name === "device_download") {
        result = downloadFile(linuxArgs, args.localPath, options);
    } else if (name === "device_guest_agent_status") result = guestAgentStatus(linuxArgs, options);
    else if (name === "device_guest_agent_provision") result = guestAgentProvision(linuxArgs, options);
    else return undefined;
    return linuxVmMcpResult(result);
}

const LINUX_VM_READ_ONLY_TOOLS = new Set(["device_inventory"]);

export async function handleLinuxVmTool(name, args = {}, options = {}) {
    if (LINUX_VM_READ_ONLY_TOOLS.has(name)) return handleLinuxVmToolUnlocked(name, args, options);
    const createsDevice = name === "device_create" && args.backend === LINUX_VM_BACKEND;
    if (createsDevice && (Object.hasOwn(args, "deviceId") || Object.hasOwn(args, "labId"))) {
        return linuxVmMcpResult({ ok: false, error: "vm-creation-id-not-supported" });
    }
    const admittedLabId = createsDevice ? qemuCreationId(options) : undefined;
    const deviceId = admittedLabId ?? (typeof args.deviceId === "string" ? args.deviceId : null);
    if (!deviceId) return handleLinuxVmToolUnlocked(name, args, options);
    return withOwnerDeviceOperation("linux", deviceId, () => handleLinuxVmToolUnlocked(name, args, options, admittedLabId));
}

export async function handleLinuxVmManagementTool(name, args = {}, options = {}) {
    if (args.backend !== LINUX_VM_BACKEND) return undefined;
    if (name === "device_image_list") return linuxVmMcpResult(listImages(options));
    if (name !== "device_image_import") return undefined;
    return withOwnerDeviceOperation("linux", "__images__", () => linuxVmMcpResult(importImage(args, options)));
}

/** @param {{env?: Record<string, string | undefined>, stateRoot?: string, ownerId?: string, qemuPath?: string, qemuImgPath?: string, kvmPath?: string, kvmAvailable?: boolean}} [options] */
function linuxDeviceObservation(options = {}) {
    const ctx = context(options);
    const labsRoot = join(ctx.ownerRoot, "labs");
    return createDeviceObservation({
        kind: "linux-vm",
        capabilities: LINUX_VM_CAPABILITIES,
        ownerId: () => ctx.owner,
        now: () => Date.now(),
        readPhysicalLeases: backend => observationPhysicalLeases(backend),
        runnerFacts: () => {
            const qemu = options.qemuPath ?? programFile("qemu-system-x86_64", ctx.env.PATH);
            const qemuImg = options.qemuImgPath ?? programFile("qemu-img", ctx.env.PATH);
            const kvmPath = options.kvmPath || "/dev/kvm";
            return {
                ownerId: ctx.owner,
                stateRoot: ctx.stateRoot,
                runner: ctx.env.CCC_LAB_RUNNER,
                runnerStatus: ctx.env.CCC_LAB_RUNNER_STATUS,
                unsupportedReason: ctx.env.CCC_LAB_RUNNER_UNSUPPORTED_REASON,
                kvmPath,
                kvmAvailable: options.kvmAvailable ?? existsSync(kvmPath),
                qemu,
                qemuImg,
            };
        },
        labsRootExists: () => existsSync(labsRoot),
        labEntries: () => readdirSync(labsRoot, { withFileTypes: true }),
        readLab: name => readLab(ctx, name),
    });
}

/**
 * Bind trusted owner storage and guarded native copy/transport leaves for one
 * current invocation. The application receives facts and effects, not context.
 * @param {{env?:Record<string,string|undefined>,stateRoot?:string,ownerId?:string,now?:unknown,workspaceRoot?:string,allowedWorkspaceRoots?:string[],allowedGuestRoots?:unknown,guestTransportRunner?:(transport:import("../ports/qemu-guest-transfer.mjs").QemuGuestTransport,context:{lab:import("../domain/qemu-lifecycle.mjs").QemuLab,env:Record<string,string|undefined>})=>import("../ports/qemu-guest-transfer.mjs").QemuGuestTransportOutcome,sshTimeoutMs?:number,sshPath?:string|null,scpPath?:string|null,sshCommandRunner?:(command:string,args:string[],options:{cwd:string,env:Record<string,string|undefined>,timeoutMs:number})=>import("../ports/qemu-lifecycle.mjs").QemuExecution|null|undefined}} [options]
 */
function qemuGuestTransferApplication(options = {}) {
    const ctx = context(options);
    return createQemuGuestTransferApplication({
        ownerId: () => ctx.owner,
        readLab: labId => {
            const loaded = readLab(ctx, labId);
            if (typeof loaded.error === "string") return { ...loaded, ok: false, error: loaded.error };
            return { ok: true, lab: loaded.lab };
        },
        allowedGuestRoots: () => options.allowedGuestRoots,
        pathWithinRoots: (roots, path) => pathInsideAny(roots, path),
        workspaceRoot: () => options.workspaceRoot || process.cwd(),
        sourcePathFacts: path => {
            const sourcePath = resolve(path);
            const allowedRoots = (options.allowedWorkspaceRoots || [options.workspaceRoot || process.cwd()]).map(root => resolve(root));
            return { sourcePath, allowedRoots, withinRoots: pathInsideAny(allowedRoots, sourcePath) };
        },
        pushStage: lab => {
            // Left by a push that was cut off.
            for (const name of readdirSync(lab.paths.labDir)) if (name.startsWith(PUSH_STAGE)) rmSync(join(lab.paths.labDir, name), { recursive: true, force: true });
            return mkdtempSync(join(lab.paths.labDir, PUSH_STAGE));
        },
        defaultPullDestination: (lab, name) => join(resolve(lab.paths.artifactsDir), name),
        destinationTimestamp: () => nowIso(),
        resolvePullDestination: (lab, path) => {
            const result = resolveGuestPullDestination(lab, path);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ok: true, destinationPath: result.destinationPath };
        },
        scanCopySource: (path, policy) => {
            const result = collectCopyPlan(path, policy);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ...result, ok: true };
        },
        copyPlan: (plan, destination, replace) => {
            const result = copyPlanTo(plan, destination, replace);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ...result, ok: true };
        },
        transportRunner: lab => {
            const runner = guestTransportRunnerForLab(lab, options);
            return typeof runner === "function" ? transport => runner(transport, { lab, env: ctx.env }) : null;
        },
        preflightTransport: (lab, transport) => {
            const result = preflightGuestTransport(lab, transport, ctx.env, options);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ok: true };
        },
        exists: path => existsSync(path),
        removeDirectory: path => { rmSync(path, { recursive: true, force: true }); },
        ensureDirectory: path => { mkdirSync(path, { recursive: true }); },
        pullStage: destination => {
            const parent = dirname(destination), name = basename(destination);
            // The name of the folder is not in it: a scan refuses what is called `.env.…` or ends in `.key`.
            const prefix = `.ccc-pull-${createHash("sha256").update(name).digest("hex").slice(0, 16)}-`, earlierPrefix = `.${name}.pull-`;
            // Left by a pull that was cut off. Between its two renames the folder of before has only its other name.
            for (const left of existsSync(parent) ? readdirSync(parent) : []) {
                if (!left.startsWith(prefix) && !left.startsWith(earlierPrefix)) continue;
                if (left.endsWith(".previous") && !existsSync(destination)) renameSync(join(parent, left), destination);
                else rmSync(join(parent, left), { recursive: true, force: true });
            }
            return join(parent, `${prefix}${randomUUID()}`);
        },
        publishDirectory: (stage, destination) => {
            const previous = `${stage}.previous`, replaces = existsSync(destination);
            if (replaces) renameSync(destination, previous);
            try { renameSync(stage, destination); }
            catch (error) { if (replaces) renameSync(previous, destination); throw error; }
            rmSync(previous, { recursive: true, force: true });
        },
        removeSkipped: (stage, path) => { rmSync(join(stage, path), { recursive: true, force: true }); },
        writeLab: lab => { writeLab(ctx, lab); },
        clock: () => nowIso(options),
    });
}

/** Bind native owner state, current process existence and bounded SSH effects.
 * @param {{
 *   env?:Record<string,string|undefined>, stateRoot?:string, ownerId?:string, now?:string,
 *   sshPath?:string|null, scpPath?:string|null, sshTimeoutMs?:number, guestAgentTimeoutMs?:number,
 *   processExists?:import('../ports/qemu-guest-access.mjs').QemuGuestAccessPorts['processExists'],
 *   readinessProbeRunner?:import('../ports/qemu-guest-access.mjs').QemuGuestAccessPorts['observeReadiness'],
 *   sshCommandRunner?:(command:string,args:(string|undefined)[],options:{cwd:string,env:Record<string,string|undefined>,timeoutMs:number})=>(import('../ports/qemu-lifecycle.mjs').QemuExecution & {then?:never}) | null | undefined
 * }} [options]
 */
function qemuGuestAccessApplication(options = {}) {
    const ctx = context(options);
    return createQemuGuestAccessApplication({
        ownerId: () => ctx.owner,
        readLab: labId => {
            const loaded = readLab(ctx, labId);
            if (typeof loaded.error === "string") return { ...loaded, ok: false, error: loaded.error };
            return { ok: true, lab: loaded.lab };
        },
        writeLab: lab => { writeLab(ctx, lab); return undefined; },
        clock: () => nowIso(options),
        processExists: (pid, lab) => (options.processExists || processIsAlive)(pid, lab),
        sshAvailable: () => Boolean(sshCommandPaths(ctx.env, options).ssh),
        executeGuestCommand: (lab, commandText, timeoutMs) => {
            const command = sshCommandPaths(ctx.env, options).ssh;
            const ssh = lab.guest?.ssh;
            if (!command || !ssh) return { result: null, redactionPaths: [] };
            const args = [...sshBaseArgs(ssh, lab), sshDestination(ssh), commandText];
            return {
                result: sshRunner(options)(command, args, { cwd: lab.paths.labDir, env: ctx.env, timeoutMs }),
                redactionPaths: [command],
            };
        },
        sshReadinessTimeoutMs: () => options.sshTimeoutMs,
        guestAgentReadinessTimeoutMs: () => options.guestAgentTimeoutMs,
        hasReadinessObservation: () => typeof options.readinessProbeRunner === "function",
        observeReadiness: (lab, facts) => typeof options.readinessProbeRunner === "function"
            ? options.readinessProbeRunner(lab, facts)
            : undefined,
    });
}

/** Bind canonical file facts and guarded copy, disk and command effects.
 * @param {{
 *   env?:Record<string,string|undefined>, stateRoot?:string, ownerId?:string, now?:string,
 *   workspaceRoot?:string, allowedWorkspaceRoots?:string[], providerCommandTimeoutMs?:unknown,
 *   qemuPath?:string, qemuImgPath?:string, kvmPath?:string, kvmAvailable?:boolean,
 *   commandRunner?:(command:string,args:string[],options:{cwd:string,env:Record<string,string|undefined>,timeoutMs:number})=>ReturnType<import('../ports/qemu-owned-data.mjs').QemuOwnedDataPorts['executeSnapshot']>
 * }} [options]
 */
function qemuOwnedDataApplication(options = {}) {
    const ctx = context(options);
    return createQemuOwnedDataApplication({
        ownerId: () => ctx.owner,
        readLab: labId => {
            const loaded = readLab(ctx, labId);
            if (typeof loaded.error === "string") return { ...loaded, ok: false, error: loaded.error };
            return { ok: true, lab: loaded.lab };
        },
        writeLab: lab => { writeLab(ctx, lab); },
        clock: () => nowIso(options),
        workspaceRoot: () => options.workspaceRoot || process.cwd(),
        sourcePathFacts: path => {
            const sourcePath = resolve(path);
            const allowedRoots = (options.allowedWorkspaceRoots || [options.workspaceRoot || process.cwd()]).map(root => resolve(root));
            return { sourcePath, allowedRoots, withinRoots: pathInsideAny(allowedRoots, sourcePath) };
        },
        workspacePathFacts: lab => {
            const destinationPath = lab.paths?.workspaceDir || join(lab.paths.labDir, "workspace");
            return { destinationPath, withinLab: inside(lab.paths.labDir, destinationPath) };
        },
        artifactRoots: lab => ({
            artifactsDir: resolve(lab.paths.artifactsDir),
            workspaceDir: resolve(lab.paths.workspaceDir || join(lab.paths.labDir, "workspace")),
        }),
        exportRoot: lab => resolve(lab.paths.exportsDir || join(ctx.ownerRoot, "exports", lab.id)),
        defaultExportName: () => nowIso().replace(/[^0-9A-Za-z._-]+/g, "-"),
        resolvePath: (base, path) => resolve(isAbsolute(path) ? path : join(base, path)),
        pathWithinRoots: (roots, path) => pathInsideAny(roots, path),
        scanCopySource: (path, policy) => {
            const result = collectCopyPlan(path, policy);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ...result, ok: true };
        },
        copyFiles: (plan, destination, replace) => {
            const result = copyPlanTo(plan, destination, replace);
            if (typeof result.error === "string") return { ...result, ok: false, error: result.error };
            return { ...result, ok: true };
        },
        diskPath: lab => {
            const result = validateLabDiskPath(lab);
            if (!result.ok) return { ...result, ok: false, error: result.error };
            return { ...result, ok: true };
        },
        fileExists: path => existsSync(path),
        materializeDisk: labId => qemuImageDiskTargetApplication(options).materializeDisk({ labId }),
        qemuImgAvailable: () => Boolean(labProviderStatus(options).qemuImg),
        commandTimeoutMs: () => options.providerCommandTimeoutMs,
        executeSnapshot: (action, name, diskPath, lab, timeoutMs) => {
            const command = labProviderStatus(options).qemuImg;
            if (!command) return { ok: false, status: null, stdout: "", stderr: "qemu-img-unavailable" };
            const flag = action === "create" ? "-c" : action === "restore" ? "-a" : "-d";
            const args = ["snapshot", flag, name, diskPath];
            /** @type {NonNullable<typeof options.commandRunner>} */
            const runner = options.commandRunner || ((command, args, runOptions) => {
                const result = spawnSync(command, args, {
                    cwd: runOptions.cwd,
                    env: runOptions.env,
                    encoding: "utf8",
                    timeout: runOptions.timeoutMs,
                    maxBuffer: PROVIDER_COMMAND_MAX_BUFFER_BYTES,
                });
                return { ok: result.status === 0, status: result.status, stdout: result.stdout, stderr: result.stderr, command, args };
            });
            return runner(command, args, { cwd: lab.paths.labDir, env: options.env || process.env, timeoutMs });
        },
    });
}
