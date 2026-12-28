import { execFile, spawnSync } from "child_process";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { canonicalWindowsPowerShellPath, canonicalWindowsSystemExecutablePath, hiddenWindowsPowerShellArgs } from "./windows-system-powershell.mjs";
import { compareProcessRecords, fixedPsArguments, fixedPsEnvironment, livenessOfSignal, parseFixedPsFacts, parseLinuxProcessStat, parseWindowsProcessFacts, processAnswerMs, recordedProcessEnded, relateProcessStart, relateStartTokens, sameProcessRecord, unreadableCommand, windowsSystemModulesOnly } from "../domain/process-identity.mjs";

function captureRemainingMs(durationMs, options = {}) {
    const now = options.now || (() => performance.now());
    let previous = now();
    let remaining = Number.isFinite(previous) ? Math.min(Number.MAX_SAFE_INTEGER, durationMs) : 0;
    const clampParent = () => {
        if (options.remainingMs) {
            const parent = options.remainingMs();
            remaining = Number.isFinite(parent) ? Math.max(0, Math.min(remaining, parent)) : 0;
        }
    };
    clampParent();
    return () => {
        const current = now();
        if (!Number.isFinite(current) || !Number.isFinite(previous)) remaining = 0;
        else {
            remaining = Math.max(0, remaining - Math.max(0, current - previous));
            previous = Math.max(previous, current);
        }
        clampParent();
        return remaining;
    };
}

function nativeTimeout(remainingMs, cap = processAnswerMs(process.platform)) {
    return Math.min(cap, Math.floor(remainingMs()));
}

function requestedWaitMs(value = 1000) {
    const requested = Number(value);
    return Number.isFinite(requested) ? Math.max(0, requested) : 1000;
}

function terminationAllowance(timeoutMs, phases, overheadMs) {
    return timeoutMs >= (Number.MAX_SAFE_INTEGER - overheadMs) / phases
        ? Number.MAX_SAFE_INTEGER
        : Math.min(Number.MAX_SAFE_INTEGER, overheadMs + phases * timeoutMs);
}

function validPid(pid) {
    return Number.isInteger(pid) && pid > 0;
}

const sha256 = text => createHash("sha256").update(text).digest("hex");

function processIdentity(pid, startToken, commandLine) {
    return startToken && commandLine ? { pid, startToken, commandHash: sha256(commandLine) } : null;
}

function linuxProcessIdentity(pid, remainingMs) {
    try {
        if (!(remainingMs() >= 1)) return null;
        const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
        if (!(remainingMs() >= 1)) return null;
        const command = readFileSync(`/proc/${pid}/cmdline`).toString("utf-8").split("\0").filter(Boolean).join(" ");
        return processIdentity(pid, parseLinuxProcessStat(stat)?.startToken, command);
    } catch {
        return null;
    }
}

function windowsProcessIdentity(pid, remainingMs) {
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) return null;
    const script = windowsProcessIdentityScript(pid);
    const timeout = nativeTimeout(remainingMs);
    if (timeout < 1) return null;
    const result = spawnSync(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", script]), {
        encoding: "utf-8",
        timeout,
        killSignal: "SIGKILL",
        windowsHide: true,
    });
    if (result.status !== 0 || !result.stdout?.trim()) return null;
    return parseWindowsProcessIdentity(pid, result.stdout);
}

export function windowsProcessIdentityScript(pid) {
    return `${windowsSystemModulesOnly}; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $P = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; $H = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P -and $H) { $S = try { $H.StartTime.ToUniversalTime().ToString('o') } catch { $null }; $R = @{ startToken = $S; commandLine = [string]$P.CommandLine }; if (-not $S -or -not $P.CommandLine) { $R = @{ listed = $P.CreationDate.ToUniversalTime().ToString('o') } }; [pscustomobject]$R | ConvertTo-Json -Compress }`;
}

function parseWindowsProcessIdentity(pid, output) {
    let facts;
    try { facts = parseWindowsProcessFacts(JSON.parse(output)); } catch { return null; }
    if (!facts) return null;
    return { pid, startToken: facts.startToken, commandHash: facts.commandLine === null ? unreadableCommand : sha256(facts.commandLine) };
}

function windowsProcessIdentityAsync(pid, remainingMs) {
    return new Promise((resolve) => {
        const powershell = canonicalWindowsPowerShellPath();
        if (!powershell) {
            resolve(null);
            return;
        }
        const timeout = nativeTimeout(remainingMs);
        if (timeout < 1) {
            resolve(null);
            return;
        }
        execFile(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", windowsProcessIdentityScript(pid)]), {
            encoding: "utf-8",
            timeout,
            killSignal: "SIGKILL",
            windowsHide: true,
            maxBuffer: 64 * 1024,
        }, (error, stdout) => {
            resolve(error || !stdout?.trim() ? null : parseWindowsProcessIdentity(pid, stdout));
        });
    });
}

function fixedPsIdentity(pid, output) {
    const facts = parseFixedPsFacts(output, sha256);
    return facts && { pid, ...facts };
}

function psProcessIdentity(pid, remainingMs) {
    if (process.platform !== "darwin") return callerPsIdentity(pid, remainingMs);
    const timeout = nativeTimeout(remainingMs);
    if (timeout < 1) return null;
    const result = spawnSync("/bin/ps", fixedPsArguments(pid), { encoding: "utf-8", timeout, killSignal: "SIGKILL", windowsHide: true, env: fixedPsEnvironment });
    return result.status === 0 ? fixedPsIdentity(pid, result.stdout) : null;
}

/** In the locale and time zone of this program, as older versions recorded it. */
function callerPsIdentity(pid, remainingMs) {
    const executable = process.platform === "darwin" ? "/bin/ps" : "ps";
    const startedTimeout = nativeTimeout(remainingMs);
    if (startedTimeout < 1) return null;
    const started = spawnSync(executable, ["-p", String(pid), "-o", "lstart="], { encoding: "utf-8", timeout: startedTimeout, killSignal: "SIGKILL", windowsHide: true });
    const commandTimeout = nativeTimeout(remainingMs);
    if (commandTimeout < 1) return null;
    const command = spawnSync(executable, ["-p", String(pid), "-o", "command="], { encoding: "utf-8", timeout: commandTimeout, killSignal: "SIGKILL", windowsHide: true });
    const startToken = started.status === 0 ? started.stdout?.trim() : "";
    const commandLine = command.status === 0 ? command.stdout?.trim() : "";
    return processIdentity(pid, startToken ? `ps:${startToken}` : null, commandLine);
}

function execFileText(executable, args, remainingMs, env) {
    return new Promise((resolve) => {
        const timeout = nativeTimeout(remainingMs);
        if (timeout < 1) {
            resolve("");
            return;
        }
        execFile(executable, args, {
            encoding: "utf-8",
            timeout,
            killSignal: "SIGKILL",
            windowsHide: true,
            maxBuffer: 64 * 1024,
            ...(env ? { env } : {}),
        }, (error, stdout) => resolve(error ? "" : stdout?.trim() || ""));
    });
}

async function psProcessIdentityAsync(pid, remainingMs) {
    if (process.platform !== "darwin") return callerPsIdentityAsync(pid, remainingMs);
    return fixedPsIdentity(pid, await execFileText("/bin/ps", fixedPsArguments(pid), remainingMs, fixedPsEnvironment));
}

async function callerPsIdentityAsync(pid, remainingMs) {
    const executable = process.platform === "darwin" ? "/bin/ps" : "ps";
    const [startToken, commandLine] = await Promise.all([
        execFileText(executable, ["-p", String(pid), "-o", "lstart="], remainingMs),
        execFileText(executable, ["-p", String(pid), "-o", "command="], remainingMs),
    ]);
    return processIdentity(pid, startToken ? `ps:${startToken}` : null, commandLine || null);
}

// Of this process itself. Windows never runs another program in its place, so one look is enough for as long as it lives.
// Every look starts a PowerShell, and whoever waits for a lock would pay for it out of that time.
let ownOnWindows;
const isOwnOnWindows = pid => pid === process.pid && process.platform === "win32";
function keepOwn(current) {
    if (current && isOwnOnWindows(current.pid) && current.commandHash !== unreadableCommand) ownOnWindows = { ...current };
    return current;
}

function readNativeProcessIdentity(pid, remainingMs) {
    if (!validPid(pid) || !(remainingMs() >= 1)) return null;
    if (process.platform === "linux") return linuxProcessIdentity(pid, remainingMs);
    if (process.platform === "win32") return ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(windowsProcessIdentity(pid, remainingMs));
    return psProcessIdentity(pid, remainingMs);
}

/** Whether the holder of a number ended. macOS and Linux still list a process that waits for its parent,
 *  macOS also one that exits, with another command line than before. */
export function processHasEnded(pid, remainingMs = () => 5000) {
    const timeout = nativeTimeout(remainingMs);
    if (timeout < 1) return false;
    if (process.platform !== "darwin") return probeProcessLiveness(pid) === "exited";
    const options = { encoding: "utf-8", timeout, killSignal: "SIGKILL", windowsHide: true };
    const state = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], options);
    return state.status === 0 ? /[ZE]/.test(state.stdout) : probeProcessLiveness(pid) === "exited";
}

const ownChildren = new Map();

/** Keeps what was recorded about a child of this process until it exits. A launcher such as
 *  `env` or `xcrun` runs the final program in its own place: same process, other command line. */
export function rememberOwnChild(child, identity) {
    if (child.pid !== identity.pid) return;
    const entry = { child, identity };
    ownChildren.set(identity.pid, entry);
    child.once("exit", () => {
        if (ownChildren.get(identity.pid) === entry) ownChildren.delete(identity.pid);
    });
}

/** The system gives the PID of a child to no other process before its parent has seen the exit. */
function isOwnChildAfterLauncher(expected, current) {
    const entry = ownChildren.get(current.pid);
    if (!entry || entry.child.exitCode !== null || entry.child.signalCode !== null) return false;
    return sameProcessStart(entry.identity, current)
        && processIdentityMatches(entry.identity, expected);
}

/** A record of an older version on macOS can only be recognised in the wording of whoever wrote it. */
const wordedByCaller = expected => process.platform === "darwin" && typeof expected?.startToken === "string" && expected.startToken.startsWith("ps:");

/** For lock records. `mismatch` only if the holder is proved to have ended, `unavailable` keeps its lock. */
export async function compareProcess(expected, current, remainingMs = () => 5000) {
    const start = relateProcessStart(expected, current);
    if (start !== "unknown") return start === "same" ? "match" : "mismatch";
    if (!validPid(current?.pid) || !wordedByCaller(expected)) return "unavailable";
    return relateProcessStart(expected, await callerPsIdentityAsync(current.pid, remainingMs)) === "same" ? "match" : "unavailable";
}

export function readProcessIdentity(pid, options = {}) {
    const remainingMs = captureRemainingMs(2 * processAnswerMs(process.platform), options);
    const identity = readNativeProcessIdentity(pid, remainingMs);
    return identity && remainingMs() >= 1 ? identity : null;
}

export async function readProcessIdentityAsync(pid, options = {}) {
    const remainingMs = captureRemainingMs(2 * processAnswerMs(process.platform), options);
    if (!validPid(pid) || !(remainingMs() >= 1)) return null;
    const identity = process.platform === "win32" ? ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(await windowsProcessIdentityAsync(pid, remainingMs))
        : process.platform === "linux" ? linuxProcessIdentity(pid, remainingMs)
            : await psProcessIdentityAsync(pid, remainingMs);
    return identity && remainingMs() >= 1 ? identity : null;
}

/** The start of a process alone. `like` is a recorded token to compare with: one of an older version on macOS
 *  is worded as that version did. */
export function readProcessStartToken(pid, options = {}) {
    const platform = options.platform || process.platform, remainingMs = captureRemainingMs(processAnswerMs(platform), options);
    if (!validPid(pid) || !(remainingMs() >= 1)) return null;
    if (platform === "linux") {
        try { return parseLinuxProcessStat(readFileSync(`/proc/${pid}/stat`, "utf-8"))?.startToken ?? null; }
        catch { return null; }
    }
    const windows = platform === "win32", fixed = platform === "darwin" && !options.like?.startsWith("ps:");
    const executable = windows ? canonicalWindowsPowerShellPath() : platform === "darwin" ? "/bin/ps" : "ps";
    const timeout = nativeTimeout(remainingMs, processAnswerMs(platform));
    if (!executable || timeout < 1) return null;
    const result = spawnSync(executable, windows
        ? hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", `${windowsSystemModulesOnly}; $P = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P) { [Console]::Out.Write($P.StartTime.ToUniversalTime().ToString('o')) }`])
        : ["-p", String(pid), "-o", "lstart="], { encoding: "utf-8", timeout, killSignal: "SIGKILL", windowsHide: true, ...(fixed ? { env: fixedPsEnvironment } : {}) });
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `${windows ? "windows" : fixed ? "utc" : "ps"}:${value}` : null;
}

/** Whether the process that recorded this number and start ended: nobody has the number, or one that started at
 *  another time. Not being able to tell is no proof. */
export function recordedStartEnded(pid, startToken) {
    const liveness = probeProcessLiveness(pid);
    if (liveness === "exited") return true;
    return liveness === "alive" && typeof startToken === "string"
        && relateStartTokens(startToken, readProcessStartToken(pid, { like: startToken })) === "different";
}

/** Whether a token that somebody recorded names the start that was observed for this process now. */
export function startTokenAgrees(pid, recorded, observed) {
    const start = relateStartTokens(recorded, observed);
    if (start !== "unknown" || process.platform !== "darwin" || !observed || !recorded?.startsWith("ps:")) return start === "same";
    return readProcessStartToken(pid, { like: recorded }) === recorded;
}

export async function waitForProcessIdentity(pid, timeoutMs = 1000, options = {}) {
    const requested = requestedWaitMs(timeoutMs);
    // One look at a process that runs must be able to finish, however short the wait for it to appear is.
    const remainingMs = captureRemainingMs(requested > 0 && process.platform === "win32" && !options.readIdentity ? Math.max(requested, processAnswerMs("win32")) : requested, options);
    const readIdentity = options.readIdentity || ((pid) => readNativeProcessIdentity(pid, remainingMs));
    const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    while (remainingMs() >= 1) {
        const identity = readIdentity(pid);
        if (!(remainingMs() >= 1)) return null;
        if (identity) return identity;
        if ((options.probeLiveness || probeProcessLiveness)(pid) === "exited") return null;
        const delay = Math.min(50, remainingMs());
        if (!(delay > 0)) break;
        await sleep(delay);
    }
    return null;
}

/** Same PID and start, whatever program runs. Alone this proves neither the same process, as the start
 *  can be as coarse as a second, nor a different one, as a launcher runs the final program in its place. */
export function sameProcessStart(expected, current) {
    return relateProcessStart(expected, current) === "same";
}

export function processIdentityMatches(expected, current) {
    return sameProcessRecord(expected, current);
}

/** Whether what was observed proves that the recorded process ended. A mismatch alone does not: a launcher
 *  may have run its final program, and the record may be one that cannot be compared. */
export function recordedRuntimeProcessEnded(expected, observation) {
    return recordedProcessEnded(expected, observation);
}

export function refreshOwnedRuntimeProcessIdentity(runtime, options = {}) {
    const remainingMs = captureRemainingMs(2 * processAnswerMs(process.platform), options);
    if (!runtime?.processIdentity || !validPid(runtime.pid)) return runtime;
    if (!(remainingMs() >= 1)) return runtime;
    const current = (options.readIdentity || ((pid) => readNativeProcessIdentity(pid, remainingMs)))(runtime.pid);
    if (!current
        || current.commandHash === unreadableCommand
        || !sameProcessStart(runtime.processIdentity, current)
        || !(remainingMs() >= 1)) {
        return runtime;
    }
    return { ...runtime, processIdentity: current };
}

/** The one answer for a number alone. No permission to signal it means that it lives. */
export function probeProcessLiveness(pid) {
    if (!validPid(pid)) return "unknown";
    let code;
    try { process.kill(pid, 0); }
    catch (error) { code = String(error?.code); }
    const liveness = livenessOfSignal(code);
    return liveness === "alive" && process.platform === "linux" && linuxProcessHasEnded(pid) ? "exited" : liveness;
}

/** An ended child stays in the list, and takes signals, until its parent asks for its result. */
function linuxProcessHasEnded(pid) {
    try { return parseLinuxProcessStat(readFileSync(`/proc/${pid}/stat`, "utf-8"), pid)?.ended === true; }
    catch { return false; }
}

export function inspectProcessIdentity(expected, pid, options = {}) {
    const remainingMs = captureRemainingMs(2 * processAnswerMs(process.platform), options);
    const unavailable = { status: "unavailable", current: null, liveness: "unknown" };
    if (!validPid(pid) || !(remainingMs() >= 1)) return unavailable;
    const current = (options.readIdentity || ((pid) => readNativeProcessIdentity(pid, remainingMs)))(pid);
    if (current) {
        let status = isOwnChildAfterLauncher(expected, current) ? "match" : compareProcessRecords(expected, current);
        if (status === "unavailable" && wordedByCaller(expected)) status = compareProcessRecords(expected, callerPsIdentity(current.pid, remainingMs));
        if (status === "match" && !(remainingMs() >= 1)) return unavailable;
        // Not having been able to tell is no proof of a different process.
        if (status !== "unavailable" || current.commandHash !== unreadableCommand) return { status, current, liveness: "alive" };
    }
    if (!(remainingMs() >= 1)) return unavailable;
    const liveness = (options.probeLiveness || probeProcessLiveness)(pid);
    if (!(remainingMs() >= 1)) return unavailable;
    return { status: liveness === "exited" ? "exited" : "unavailable", current: null, liveness };
}

export function signalOwnedRuntimeProcess(runtime, signal = "SIGINT", options = {}) {
    const remainingMs = captureRemainingMs(2 * processAnswerMs(process.platform), options);
    if (!runtime?.runtimeId || !validPid(runtime.pid) || !runtime.processIdentity) {
        return { attempted: false, signaled: false, reason: "runtime-process-identity-missing" };
    }
    let observation = inspectProcessIdentity(runtime.processIdentity, runtime.pid, { ...options, remainingMs });
    if (observation.status === "match" && !(remainingMs() >= 1)) {
        observation = { status: "unavailable", current: null, liveness: "unknown" };
    }
    if (observation.status !== "match") {
        const reason = observation.status === "mismatch"
            ? "runtime-process-identity-mismatch"
            : observation.status === "exited"
                ? "runtime-process-exited"
                : "runtime-process-identity-unavailable";
        return {
            attempted: false,
            signaled: false,
            reason,
            ...(observation.current ? { current: observation.current } : {}),
            ...(observation.status === "exited" ? { exited: true } : {}),
            observation,
        };
    }
    try {
        (options.kill || process.kill)(runtime.pid, signal);
        return { attempted: true, signaled: true, pid: runtime.pid, signal };
    } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : null;
        return {
            attempted: true,
            signaled: false,
            exited: code === "ESRCH",
            pid: runtime.pid,
            signal,
            reason: code === "ESRCH" ? "runtime-process-exited" : "runtime-process-signal-failed",
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

async function waitForRuntimeProcessExit(pid, timeoutMs, options = {}) {
    const remainingMs = options.remainingMs;
    const phaseRemainingMs = captureRemainingMs(timeoutMs, options);
    let first = true;
    while (remainingMs() >= 1 && ((first && timeoutMs === 0) || phaseRemainingMs() > 0)) {
        const liveness = (options.probeLiveness || probeProcessLiveness)(pid);
        if (!(remainingMs() >= 1) || (timeoutMs > 0 && !(phaseRemainingMs() > 0))) return false;
        if (liveness === "exited") return true;
        first = false;
        const delay = Math.min(50, phaseRemainingMs(), remainingMs());
        if (!(delay > 0)) break;
        await (options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(delay);
    }
    return false;
}

export async function terminateOwnedRuntimeProcess(runtime, label, options = {}) {
    const timeoutMs = requestedWaitMs(options.timeoutMs ?? 1000);
    const remainingMs = captureRemainingMs(terminationAllowance(timeoutMs, 3, 2 * 3 * processAnswerMs(options.platform || process.platform)), options);
    return terminateRuntimeProcess(runtime, label, timeoutMs, { ...options, remainingMs });
}

async function reconcileFailedSignalExit(runtime, timeoutMs, options) {
    const remainingMs = captureRemainingMs(timeoutMs, options);
    const initialRemaining = remainingMs();
    const duration = Math.floor(initialRemaining);
    if (duration < 1) return false;
    // Injected identity/liveness effects do not establish native proof for their PID.
    const observeExit = options.waitForExit || (options.readIdentity || options.probeLiveness ? null : async (expected, allowance) => {
        const { waitForExpectedRuntimeExitAsync } = await import("@ccc/device-lab/device-lab/adapters/process/runtime-exit.js");
        const remainingAfterLoad = remainingMs();
        const nativeAllowance = Math.min(allowance, Math.floor(remainingAfterLoad));
        if (nativeAllowance < 1) return "unavailable";
        let first = true;
        return waitForExpectedRuntimeExitAsync(expected, nativeAllowance, {
            // The observer's deadline follows the already captured phase/parent
            // remainder, including any parent shrink while native I/O is pending.
            now: () => {
                const remaining = remainingMs();
                if (first) { first = false; return 0; }
                return Math.max(0, remainingAfterLoad - remaining);
            },
            ...(options.sleep ? { sleep: options.sleep } : {}),
        });
    });
    if (!observeExit) return false;
    try {
        const observation = await observeExit(runtime.processIdentity, duration);
        return observation === "ended" && remainingMs() >= 1;
    } catch {
        return false;
    }
}

async function terminateRuntimeProcess(runtime, label, timeoutMs, options) {
    for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"]) {
        const result = signalOwnedRuntimeProcess(runtime, signal, options);
        if (result.reason === "runtime-process-exited") return { exited: true, signaled: false, reason: result.reason };
        if (!result.signaled) {
            const signalError = result.attempted ? result.error : undefined;
            if (result.attempted && await reconcileFailedSignalExit(runtime, timeoutMs, options)) {
                return { exited: true, signaled: false, reason: "runtime-process-exited", signalError };
            }
            return {
                exited: false,
                signaled: false,
                reason: result.reason,
                error: `${label} process identity could not be verified: ${result.reason}`,
                ...(signalError ? { signalError } : {}),
            };
        }
        if (await waitForRuntimeProcessExit(runtime?.pid, timeoutMs, options)) {
            if (options.remainingMs() >= 1) return { exited: true, signaled: true };
        }
    }
    return {
        exited: false,
        signaled: true,
        error: `${label} process did not exit after SIGINT/SIGTERM/SIGKILL: ${runtime?.pid}`,
    };
}

export async function terminateOwnedRuntimeProcessTree(runtime, label, options = {}) {
    const timeoutMs = requestedWaitMs(options.timeoutMs ?? 1000);
    const windows = (options.platform || process.platform) === "win32";
    const remainingMs = captureRemainingMs(terminationAllowance(timeoutMs, windows ? 1 : 3, windows ? processAnswerMs("win32") + 10_000 : 40_000), options);
    const observation = inspectProcessIdentity(runtime?.processIdentity, runtime?.pid, { ...options, remainingMs });
    if (observation.status !== "match") {
        const reason = observation.status === "mismatch"
            ? "runtime-process-identity-mismatch"
            : observation.status === "exited"
                ? "runtime-process-exited"
                : "runtime-process-identity-unavailable";
        return {
            exited: observation.status === "exited",
            signaled: false,
            reason,
            ...((observation.status !== "exited") ? { error: `${label} process identity could not be verified: ${reason}` } : {}),
        };
    }
    if (!windows) {
        return terminateRuntimeProcess(runtime, label, timeoutMs, {
            ...options,
            remainingMs,
            kill: (_pid, signal) => (options.killTree || process.kill)(-runtime.pid, signal),
        });
    }

    const taskkill = options.taskkill || ((pid) => {
        const taskkillPath = canonicalWindowsSystemExecutablePath("taskkill.exe");
        const timeout = nativeTimeout(remainingMs, 10_000);
        if (timeout < 1) return null;
        return taskkillPath
            ? spawnSync(taskkillPath, ["/PID", String(pid), "/T", "/F"], {
                encoding: "utf-8",
                timeout,
                windowsHide: true,
            })
            : { status: null, stdout: "", stderr: "", error: new Error("windows-system-taskkill-unavailable") };
    });
    if (!(remainingMs() >= 1)) {
        return {
            exited: false,
            signaled: false,
            reason: "runtime-process-identity-unavailable",
            error: `${label} process identity could not be verified: runtime-process-identity-unavailable`,
        };
    }
    const result = taskkill(runtime.pid);
    const observedExit = await waitForRuntimeProcessExit(runtime.pid, timeoutMs, { ...options, remainingMs });
    const output = `${result?.stderr || ""}\n${result?.stdout || ""}`.trim();
    const exited = observedExit && remainingMs() >= 1;
    return {
        exited,
        signaled: result?.status === 0,
        method: "taskkill-tree",
        status: result?.status ?? null,
        ...(!exited ? { error: output || `${label} process tree did not exit` } : {}),
    };
}
