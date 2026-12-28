import { execFile, spawnSync, type ChildProcess } from "child_process";
import { createHash } from "crypto";
import { promises as fs, readFileSync } from "fs";
import { canonicalWindowsPowerShellPath, canonicalWindowsPowerShellPathAsync, hiddenWindowsPowerShellArgs, windowsStartTokenExpression } from "./windows-system-powershell.js";
import { compareProcessRecords, fixedPsArguments, fixedPsEnvironment, livenessOfSignal, parseFixedPsFacts, parseLinuxProcessStat, parseWindowsProcessFacts, processAnswerMs, recordedProcessEnded, relateProcessStart, relateStartTokens, sameProcessRecord, unreadableCommand, windowsSystemModulesOnly } from "../providers/domain/process-identity.mjs";

export type DeviceRuntimeProcessIdentity = {
    pid: number;
    startToken: string;
    commandHash: string;
    /** macOS only: one hash of both facts. Older versions word the other two in the locale and
     *  time zone of the caller and recognise a process only by this. */
    stable?: string;
};

export type DeviceRuntimeProcessObservation = {
    status: "match" | "mismatch" | "exited" | "unavailable";
    current: DeviceRuntimeProcessIdentity | null;
    liveness?: "alive" | "exited" | "unknown";
};

type ProcessIdentityOptions = {
    platform?: NodeJS.Platform;
    remainingMs?: () => number;
    readIdentity?: (pid: number) => DeviceRuntimeProcessIdentity | null;
    probeLiveness?: (pid: number) => "alive" | "exited" | "unknown";
    kill?: (pid: number, signal: NodeJS.Signals) => void;
    /** Whether a thread of this process still holds the expected process as its child. */
    childHeld?: () => boolean;
};

export type ProcessIdentityAsyncOptions = Omit<ProcessIdentityOptions, "readIdentity"> & {
    readIdentity?: (pid: number) => DeviceRuntimeProcessIdentity | null | PromiseLike<DeviceRuntimeProcessIdentity | null>;
};

function validPid(pid: unknown): pid is number {
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0;
}

function processIdentityProbeTimeoutMs(remainingMs?: () => number, platform: NodeJS.Platform = process.platform): number {
    if (!remainingMs) return processAnswerMs(platform);
    const remaining = remainingMs();
    return Number.isFinite(remaining) && remaining >= 1 ? Math.min(processAnswerMs(platform), Math.floor(remaining)) : 0;
}

function linuxProcessStartToken(pid: number, remainingMs?: () => number): string | null {
    if (!processIdentityProbeTimeoutMs(remainingMs)) return null;
    try {
        return parseLinuxProcessStartToken(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
        return null;
    }
}

function parseLinuxProcessStartToken(stat: string): string | null {
    return parseLinuxProcessStat(stat)?.startToken ?? null;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function linuxCommandLine(command: Buffer): string {
    return command.toString("utf8").split("\0").filter(Boolean).join(" ");
}

function psExecutable(platform: NodeJS.Platform): string {
    return platform === "darwin" ? "/bin/ps" : "ps";
}

function psArgs(pid: number, field: "lstart=" | "command="): string[] {
    return ["-p", String(pid), "-o", field];
}

function identityProbeOptions(timeout: number) {
    return { encoding: "utf8" as const, timeout, killSignal: "SIGKILL" as const, windowsHide: true };
}

/** A normal user may not ask a service or an elevated program for its start. Windows still lists when it was made, to the microsecond. */
const windowsListedStart = (row: string) => `${row}.CreationDate.ToUniversalTime().ToString('o')`;
function windowsProcessStartScript(pid: number): string {
    return `${windowsSystemModulesOnly}; $P = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P) { $S = try { ${windowsStartTokenExpression("$P")} } catch { $null }; `
        + `if (-not $S) { $C = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; if ($C.CreationDate) { $S = ${windowsListedStart("$C")} } }; [Console]::Out.Write($S) }`;
}

function windowsProcessStartToken(pid: number, remainingMs?: () => number): string | null {
    if (ownOnWindows && isOwnOnWindows(pid)) return ownOnWindows.startToken;
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) return null;
    const script = windowsProcessStartScript(pid);
    const timeout = processIdentityProbeTimeoutMs(remainingMs, "win32");
    if (!timeout) return null;
    const result = spawnSync(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", script]), identityProbeOptions(timeout));
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `windows:${value}` : null;
}

function psProcessStartToken(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): string | null {
    if (platform === "darwin") return fixedPsStartToken(pid, remainingMs);
    return callerPsStartToken(pid, platform, remainingMs);
}

function fixedPsStartToken(pid: number, remainingMs?: () => number): string | null {
    const timeout = processIdentityProbeTimeoutMs(remainingMs, "darwin");
    if (!timeout) return null;
    const result = spawnSync("/bin/ps", psArgs(pid, "lstart="), { ...identityProbeOptions(timeout), env: fixedPsEnvironment });
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `utc:${value}` : null;
}

/** In the locale and time zone of this program, as older versions recorded it. */
function callerPsStartToken(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): string | null {
    const timeout = processIdentityProbeTimeoutMs(remainingMs, platform);
    if (!timeout) return null;
    const result = spawnSync(psExecutable(platform), psArgs(pid, "lstart="), identityProbeOptions(timeout));
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `ps:${value}` : null;
}

/** `like` is a recorded token to compare with: one of an older version on macOS is worded as that version did. */
export function readDeviceRuntimeProcessStartToken(pid: unknown, options: Pick<ProcessIdentityOptions, "platform" | "remainingMs"> & { like?: string | null } = {}): string | null {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const platform = options.platform || process.platform;
    const token = platform === "linux" ? linuxProcessStartToken(pid, options.remainingMs)
        : platform === "win32" ? windowsProcessStartToken(pid, options.remainingMs)
            : options.like?.startsWith("ps:") ? callerPsStartToken(pid, platform, options.remainingMs)
            : psProcessStartToken(pid, platform, options.remainingMs);
    return token && processIdentityProbeTimeoutMs(options.remainingMs) ? token : null;
}

function identity(pid: number, startToken: string | null, commandLine: string | null): DeviceRuntimeProcessIdentity | null {
    if (!startToken || !commandLine) return null;
    return {
        pid,
        startToken,
        commandHash: sha256(commandLine),
    };
}

function linuxProcessIdentity(pid: number, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    try {
        const command = linuxCommandLine(readFileSync(`/proc/${pid}/cmdline`));
        return identity(pid, linuxProcessStartToken(pid, remainingMs), command);
    } catch {
        return null;
    }
}

function windowsProcessIdentity(pid: number, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) return null;
    const script = windowsProcessIdentityScript(pid);
    const timeout = processIdentityProbeTimeoutMs(remainingMs, "win32");
    if (!timeout) return null;
    const result = spawnSync(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", script]), identityProbeOptions(timeout));
    if (result.status !== 0 || !result.stdout?.trim()) return null;
    return parseWindowsProcessIdentity(pid, result.stdout);
}

function windowsProcessIdentityScript(pid: number): string {
    return `${windowsSystemModulesOnly}; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $P = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; $H = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P -and $H) { $S = try { ${windowsStartTokenExpression("$H")} } catch { $null }; $R = @{ startToken = $S; commandLine = [string]$P.CommandLine }; if (-not $S -or -not $P.CommandLine) { $R = @{ listed = ${windowsListedStart("$P")} } }; [pscustomobject]$R | ConvertTo-Json -Compress }`;
}

export const windowsProcessIdentityScriptForTest = windowsProcessIdentityScript;

function parseWindowsProcessIdentity(pid: number, output: string): DeviceRuntimeProcessIdentity | null {
    let facts;
    try { facts = parseWindowsProcessFacts(JSON.parse(output)); } catch { return null; }
    if (!facts) return null;
    return { pid, startToken: facts.startToken, commandHash: facts.commandLine === null ? unreadableCommand : sha256(facts.commandLine) };
}

async function windowsProcessIdentityAsync(pid: number, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    const powershell = await canonicalWindowsPowerShellPathAsync();
    if (!powershell) return null;
    const output = await execFileText(powershell,
        hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", windowsProcessIdentityScript(pid)]), remainingMs);
    return output ? parseWindowsProcessIdentity(pid, output) : null;
}

function fixedPsIdentity(pid: number, output: string | undefined): DeviceRuntimeProcessIdentity | null {
    const facts = parseFixedPsFacts(output, sha256);
    return facts && { pid, ...facts };
}

/** Whether the recorded process ended, for the holder of its number. macOS and Linux still list a process
 *  that waits for its parent, macOS also one that exits, with another command line than before. */
export function deviceRuntimeProcessHasEnded(pid: number, remainingMs?: () => number): boolean {
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return false;
    if (process.platform !== "darwin") return probeDeviceRuntimeProcessLiveness(pid) === "exited";
    const state = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], identityProbeOptions(timeout));
    return state.status === 0 ? /[ZE]/.test(state.stdout) : probeDeviceRuntimeProcessLiveness(pid) === "exited";
}

type OwnChild = Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "once">;
/** `seen` has every program that was observed in the place of this child, so a record of any of them is its own. */
const ownChildren = new Map<number, { child: OwnChild; seen: DeviceRuntimeProcessIdentity[] }>();

/** Keeps what was recorded about a child of this process until it exits. A launcher such as
 *  `env` or `xcrun` runs the final program in its own place: same process, other command line. */
export function rememberOwnChild(child: OwnChild, identity: DeviceRuntimeProcessIdentity): void {
    if (child.pid !== identity.pid) return;
    const entry = { child, seen: [identity] };
    ownChildren.set(identity.pid, entry);
    child.once("exit", () => {
        if (ownChildren.get(identity.pid) === entry) ownChildren.delete(identity.pid);
    });
}

/** The system gives the PID of a child to no other process before its parent has seen the exit. */
function isOwnChildAfterLauncher(expected: unknown, current: DeviceRuntimeProcessIdentity): boolean {
    const entry = ownChildren.get(current.pid);
    if (!entry || entry.child.exitCode !== null || entry.child.signalCode !== null) return false;
    if (!sameDeviceRuntimeProcessStart(entry.seen[0], current)) return false;
    if (!entry.seen.some(identity => deviceRuntimeProcessIdentityMatches(identity, expected))) return false;
    if (!entry.seen.some(identity => deviceRuntimeProcessIdentityMatches(identity, current))) entry.seen.push(current);
    return true;
}

/** A record of an older version on macOS can only be recognised in the wording of whoever wrote it. */
const wordedByCaller = (expected: unknown) => process.platform === "darwin"
    && (expected as Partial<DeviceRuntimeProcessIdentity> | null)?.startToken?.startsWith("ps:") === true;

/** For lock records. `mismatch` only if the holder is proved to have ended, `unavailable` keeps its lock. */
export async function compareDeviceRuntimeProcess(expected: unknown, current: unknown, remainingMs?: () => number): Promise<"match" | "mismatch" | "unavailable"> {
    const start = relateProcessStart(expected, current);
    if (start !== "unknown") return start === "same" ? "match" : "mismatch";
    const pid = (current as { pid?: unknown } | null)?.pid;
    if (!validPid(pid) || !wordedByCaller(expected)) return "unavailable";
    const worded = relateProcessStart(expected, await callerPsIdentityAsync(pid, "darwin", remainingMs));
    return worded === "same" ? "match" : "unavailable";
}

function psProcessIdentity(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    if (platform !== "darwin") return callerPsIdentity(pid, platform, remainingMs);
    const timeout = processIdentityProbeTimeoutMs(remainingMs, "darwin");
    if (!timeout) return null;
    const result = spawnSync("/bin/ps", fixedPsArguments(pid), { ...identityProbeOptions(timeout), env: fixedPsEnvironment });
    return result.status === 0 ? fixedPsIdentity(pid, result.stdout) : null;
}

function callerPsIdentity(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    const timeout = processIdentityProbeTimeoutMs(remainingMs, platform);
    if (!timeout) return null;
    const command = spawnSync(psExecutable(platform), psArgs(pid, "command="), identityProbeOptions(timeout));
    const commandLine = command.status === 0 ? command.stdout?.trim() : "";
    return identity(pid, callerPsStartToken(pid, platform, remainingMs), commandLine || null);
}

function execFileText(executable: string, args: string[], remainingMs?: () => number, env?: NodeJS.ProcessEnv): Promise<string> {
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return Promise.resolve("");
    return new Promise((resolve) => {
        execFile(executable, args, {
            ...identityProbeOptions(timeout),
            maxBuffer: 64 * 1024,
            ...(env ? { env } : {}),
        }, (error, stdout) => resolve(error ? "" : stdout?.trim() || ""));
    });
}

async function psProcessIdentityAsync(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    if (platform !== "darwin") return callerPsIdentityAsync(pid, platform, remainingMs);
    return fixedPsIdentity(pid, await execFileText("/bin/ps", fixedPsArguments(pid), remainingMs, fixedPsEnvironment));
}

async function callerPsIdentityAsync(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    const executable = psExecutable(platform);
    const commandLine = await execFileText(executable, psArgs(pid, "command="), remainingMs);
    const startToken = await execFileText(executable, psArgs(pid, "lstart="), remainingMs);
    return identity(pid, startToken ? `ps:${startToken}` : null, commandLine || null);
}

async function linuxProcessIdentityAsync(pid: number, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    try {
        const command = linuxCommandLine(await fs.readFile(`/proc/${pid}/cmdline`));
        if (!processIdentityProbeTimeoutMs(remainingMs)) return null;
        const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8");
        return identity(pid, parseLinuxProcessStartToken(stat), command);
    } catch {
        return null;
    }
}

/** Of this process itself. Windows never runs another program in its place, so one look is enough for as long as it lives.
 *  Every look starts a PowerShell, and whoever waits for a lock would pay for it out of that time. */
let ownOnWindows: DeviceRuntimeProcessIdentity | undefined;
const isOwnOnWindows = (pid: number) => pid === process.pid && process.platform === "win32";
function keepOwn(current: DeviceRuntimeProcessIdentity | null): DeviceRuntimeProcessIdentity | null {
    if (current && isOwnOnWindows(current.pid) && current.commandHash !== unreadableCommand) ownOnWindows = { ...current };
    return current;
}

function readNativeDeviceRuntimeProcessIdentity(pid: unknown, options: ProcessIdentityOptions): DeviceRuntimeProcessIdentity | null {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const platform = options.platform || process.platform;
    return platform === "linux" ? linuxProcessIdentity(pid, options.remainingMs)
        : platform === "win32" ? ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(windowsProcessIdentity(pid, options.remainingMs))
            : psProcessIdentity(pid, platform, options.remainingMs);
}

export function readDeviceRuntimeProcessIdentity(pid: unknown, options: ProcessIdentityOptions = {}): DeviceRuntimeProcessIdentity | null {
    const current = readNativeDeviceRuntimeProcessIdentity(pid, options);
    return current && processIdentityProbeTimeoutMs(options.remainingMs) ? current : null;
}

async function readNativeDeviceRuntimeProcessIdentityAsync(pid: number, options: ProcessIdentityAsyncOptions): Promise<DeviceRuntimeProcessIdentity | null> {
    const platform = options.platform || process.platform;
    return platform === "linux" ? linuxProcessIdentityAsync(pid, options.remainingMs)
        : platform === "win32" ? ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(await windowsProcessIdentityAsync(pid, options.remainingMs))
            : psProcessIdentityAsync(pid, platform, options.remainingMs);
}

export async function readDeviceRuntimeProcessIdentityAsync(pid: unknown, options: ProcessIdentityAsyncOptions = {}): Promise<DeviceRuntimeProcessIdentity | null> {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const current = await (options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentityAsync(value, options)))(pid);
    return current && processIdentityProbeTimeoutMs(options.remainingMs) ? current : null;
}

/** What this process stores about itself for others to recognise it by. */
export function ownProcessRecord(remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    let own = readDeviceRuntimeProcessIdentity(process.pid, { remainingMs });
    // Right after the login or below a virus scanner the first PowerShell can take longer than it may.
    for (let tries = 0; !own && process.platform === "win32" && tries < 2 && processIdentityProbeTimeoutMs(remainingMs); tries++) own = readDeviceRuntimeProcessIdentity(process.pid, { remainingMs });
    return own && processIdentityProbeTimeoutMs(remainingMs) ? own : null;
}

/** Same PID and start, whatever program runs. Alone this proves neither the same process, as the start
 *  can be as coarse as a second, nor a different one, as a launcher runs the final program in its place. */
export function sameDeviceRuntimeProcessStart(expected: unknown, current: unknown): boolean {
    return relateProcessStart(expected, current) === "same";
}

/** Whether a token that somebody recorded names the start that was observed for this process now. */
export function deviceRuntimeStartTokenAgrees(pid: number, recorded: string | null | undefined, observed: string | null | undefined, platform: NodeJS.Platform = process.platform): boolean {
    const start = relateStartTokens(recorded, observed);
    if (start !== "unknown" || platform !== "darwin" || process.platform !== "darwin" || !observed || !recorded?.startsWith("ps:")) return start === "same";
    return callerPsStartToken(pid, platform) === recorded;
}

export function deviceRuntimeProcessIdentityMatches(expected: unknown, current: unknown): boolean {
    return sameProcessRecord(expected, current);
}

/** Whether what was observed proves that the recorded process ended. A mismatch alone does not: a launcher
 *  may have run its final program, and the record may be one that cannot be compared. */
export function recordedDeviceRuntimeProcessEnded(expected: unknown, observation: DeviceRuntimeProcessObservation): boolean {
    return recordedProcessEnded(expected, observation);
}

export function probeDeviceRuntimeProcessLiveness(pid: unknown): "alive" | "exited" | "unknown" {
    if (!validPid(pid)) return "unknown";
    let code: string | undefined;
    try { process.kill(pid, 0); }
    catch (error) { code = String((error as NodeJS.ErrnoException | null)?.code); }
    const liveness = livenessOfSignal(code);
    return liveness === "alive" && process.platform === "linux" && linuxProcessHasEnded(pid) ? "exited" : liveness;
}

/** An ended child stays in the list, and takes signals, until its parent asks for its result. */
function linuxProcessHasEnded(pid: number): boolean {
    try { return parseLinuxProcessStat(readFileSync(`/proc/${pid}/stat`, "utf8"), pid)?.ended === true; }
    catch { return false; }
}

/** Whether the process that recorded this number and start ended: nobody has the number, or one that started at
 *  another time. Not being able to tell is no proof. */
export function recordedDeviceRuntimeStartEnded(pid: unknown, startToken: unknown): boolean {
    const liveness = probeDeviceRuntimeProcessLiveness(pid);
    if (liveness === "exited") return true;
    return liveness === "alive" && typeof startToken === "string"
        && relateStartTokens(startToken, readDeviceRuntimeProcessStartToken(pid, { like: startToken })) === "different";
}

/** The identity takes a further program there, for half a second and more. A number that nobody has needs none. */
const endedOnWindows = (pid: number, options: ProcessIdentityAsyncOptions) => (options.platform || process.platform) === "win32" && !options.readIdentity && !options.probeLiveness
    && probeDeviceRuntimeProcessLiveness(pid) === "exited";

export function inspectDeviceRuntimeProcessIdentity(
    expected: unknown,
    pid: unknown,
    options: ProcessIdentityOptions = {},
): DeviceRuntimeProcessObservation {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    if (endedOnWindows(pid, options)) return { status: "exited", current: null, liveness: "exited" };
    const readIdentity = options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentity(value, options));
    const current = readIdentity(pid);
    const observation = classifyCurrentIdentity(expected, current, options);
    return observation || inspectMissingIdentity(pid, options);
}

function classifyCurrentIdentity(
    expected: unknown,
    current: DeviceRuntimeProcessIdentity | null,
    { remainingMs, childHeld }: Pick<ProcessIdentityOptions, "remainingMs" | "childHeld">,
): DeviceRuntimeProcessObservation | null {
    const hasTime = processIdentityProbeTimeoutMs(remainingMs) > 0;
    if (current) {
        let status = isOwnChildAfterLauncher(expected, current) || (sameDeviceRuntimeProcessStart(expected, current) && childHeld?.() === true)
            ? "match" as const : compareProcessRecords(expected, current);
        if (status === "unavailable" && wordedByCaller(expected)) status = compareProcessRecords(expected, callerPsIdentity(current.pid, "darwin", remainingMs));
        if (status === "match" && !hasTime) return { status: "unavailable", current: null, liveness: "unknown" };
        // Not having been able to tell is no proof of a different process.
        if (status === "unavailable" && current.commandHash === unreadableCommand) return hasTime ? null : { status, current: null, liveness: "unknown" };
        return { status, current, liveness: "alive" };
    }
    if (!hasTime) return { status: "unavailable", current: null, liveness: "unknown" };
    return null;
}

function inspectMissingIdentity(pid: number, options: Pick<ProcessIdentityOptions, "remainingMs" | "probeLiveness">): DeviceRuntimeProcessObservation {
    const liveness = (options.probeLiveness || probeDeviceRuntimeProcessLiveness)(pid);
    if (!processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    return { status: liveness === "exited" ? "exited" : "unavailable", current: null, liveness };
}

export async function inspectDeviceRuntimeProcessIdentityAsync(
    expected: unknown,
    pid: unknown,
    options: ProcessIdentityAsyncOptions = {},
): Promise<DeviceRuntimeProcessObservation> {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    const expectedRecord = expected as Partial<DeviceRuntimeProcessIdentity> | null;
    const saved = expectedRecord && typeof expectedRecord === "object" && !Array.isArray(expectedRecord)
        ? { pid: expectedRecord.pid, startToken: expectedRecord.startToken, commandHash: expectedRecord.commandHash, stable: expectedRecord.stable } : expected;
    if (endedOnWindows(pid, options)) return { status: "exited", current: null, liveness: "exited" };
    const readIdentity = options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentityAsync(value, options));
    const current = await readIdentity(pid);
    const observation = classifyCurrentIdentity(saved, current, options);
    return observation || inspectMissingIdentity(pid, options);
}

function admitRuntimeSignal(runtime: unknown) {
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) {
        return { refusal: { attempted: false, ok: false, reason: "runtime-process-metadata-missing" } };
    }
    const record = runtime as Record<string, unknown>;
    if (typeof record.runtimeId !== "string" || !validPid(record.pid) || !record.processIdentity) {
        return { refusal: { attempted: false, ok: false, reason: "runtime-process-identity-missing" } };
    }
    return { record: { pid: record.pid, processIdentity: record.processIdentity } };
}

function signalObservedRuntimeProcess(
    pid: number,
    signal: NodeJS.Signals,
    observation: DeviceRuntimeProcessObservation,
    options: Pick<ProcessIdentityOptions, "remainingMs" | "kill">,
) {
    if (observation.status !== "match") {
        if (observation.status === "exited") {
            return { attempted: false, ok: true, stale: true, reason: "runtime-process-exited", observation };
        }
        return {
            attempted: false,
            ok: false,
            reason: observation.status === "mismatch"
                ? "runtime-process-identity-mismatch"
                : "runtime-process-identity-unavailable",
            observation,
        };
    }
    if (!processIdentityProbeTimeoutMs(options.remainingMs)) {
        const unavailable: DeviceRuntimeProcessObservation = { status: "unavailable", current: null, liveness: "unknown" };
        return { attempted: false, ok: false, reason: "runtime-process-identity-unavailable", observation: unavailable };
    }
    try {
        (options.kill || process.kill)(pid, signal);
        return { attempted: true, ok: true, pid, signal };
    } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : null;
        return {
            attempted: true,
            ok: code === "ESRCH",
            stale: code === "ESRCH",
            pid,
            signal,
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

export function signalDeviceRuntimeProcess(runtime: unknown, signal: NodeJS.Signals = "SIGINT", options: ProcessIdentityOptions = {}) {
    const admitted = admitRuntimeSignal(runtime);
    if (admitted.refusal) return admitted.refusal;
    const { pid, processIdentity } = admitted.record;
    return signalObservedRuntimeProcess(pid, signal, inspectDeviceRuntimeProcessIdentity(processIdentity, pid, options), options);
}

export async function signalDeviceRuntimeProcessAsync(runtime: unknown, signal: NodeJS.Signals = "SIGINT", options: ProcessIdentityAsyncOptions = {}) {
    const admitted = admitRuntimeSignal(runtime);
    if (admitted.refusal) return admitted.refusal;
    const { pid, processIdentity } = admitted.record;
    const observation = await inspectDeviceRuntimeProcessIdentityAsync(processIdentity, pid, options);
    // No yield between the final allowance check and the caller's authority-checking kill.
    return signalObservedRuntimeProcess(pid, signal, observation, options);
}

/** The same without waiting for the program that has to be asked on Windows and macOS. */
export async function readStableProcessStartAsync(pid: number): Promise<string | null> {
    if (process.platform === "linux") return readDeviceRuntimeProcessStartToken(pid);
    if (process.platform === "darwin") {
        const value = await execFileText("/bin/ps", psArgs(pid, "lstart="), undefined, fixedPsEnvironment);
        return value ? `utc:${value}` : null;
    }
    if (ownOnWindows && isOwnOnWindows(pid)) return ownOnWindows.startToken;
    const powershell = await canonicalWindowsPowerShellPathAsync();
    const value = powershell && await execFileText(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", windowsProcessStartScript(pid)]));
    return value ? `windows:${value}` : null;
}

/** Start time of a process, the same for every caller. For values that this version alone writes. */
export function readStableProcessStart(pid: number): string | null {
    return readDeviceRuntimeProcessStartToken(pid);
}
